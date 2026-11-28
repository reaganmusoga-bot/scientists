/* ============================================================
   SciPool UG — Auth
   Sign up, sign in, profile load.
   Super Admin email is fixed: admin@gmail.com
   ============================================================ */

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as fbSignOut,
  onAuthStateChanged,
  updateProfile,
  sendPasswordResetEmail
} from "firebase/auth";
import { doc, setDoc, getDoc, serverTimestamp } from "firebase/firestore";
import { auth, db } from "./firebase.js";
import { uploadToCloudinary } from "./cloudinary.js";

/** Fixed Super Admin identity (email cannot change; password can) */
export const SUPER_ADMIN_EMAIL = "admin@gmail.com";

export function isSuperAdminEmail(email) {
  return String(email || "").toLowerCase().trim() === SUPER_ADMIN_EMAIL;
}

export async function uploadAvatar(uid, dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  const file = new File([blob], `avatar-${uid}.jpg`, { type: blob.type || "image/jpeg" });
  const result = await uploadToCloudinary(file);
  return result.url;
}

/**
 * Roles that require Super Admin approval before full access.
 * Young Scientist + University Chapter self-activate immediately.
 */
function needsApproval(role) {
  return (
    role === "Industry / Investor" ||
    role === "Government / Policy" ||
    role === "investor" ||
    role === "government"
  );
}

export async function signUpUser({
  email, password, name, phone, district, gender, role, profile, avatarDataUrl
}) {
  // Never allow public signup as Super Admin
  if (isSuperAdminEmail(email)) {
    throw new Error("This email is reserved for the platform Super Administrator.");
  }

  const cred = await createUserWithEmailAndPassword(auth, email, password);
  const uid = cred.user.uid;

  let avatarUrl = null;
  if (avatarDataUrl) avatarUrl = await uploadAvatar(uid, avatarDataUrl);

  const pending = needsApproval(role);

  await setDoc(doc(db, "users", uid), {
    uid,
    name,
    email: email.toLowerCase().trim(),
    phone: phone || "",
    district: district || "",
    gender: gender || "",
    role,
    profile: profile || {},
    avatarUrl,
    // Approval workflow
    status: pending ? "pending" : "approved",
    accountStatus: pending ? "pending" : "approved",
    verified: !pending, // self-serve roles start verified; investors/gov wait
    joinedAt: serverTimestamp()
  });

  await updateProfile(cred.user, { displayName: name });
  return cred.user;
}

export async function signInUser(email, password) {
  return await signInWithEmailAndPassword(auth, email, password);
}

export async function signOutUser() {
  return await fbSignOut(auth);
}

export function onAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

/**
 * Load Firestore profile. If missing (e.g. Auth-only Super Admin),
 * create / return a synthetic profile so the UI can work.
 */
export async function getUserProfile(uid) {
  const ref = doc(db, "users", uid);
  const snap = await getDoc(ref);

  if (snap.exists()) {
    const data = snap.data();
    // Always ensure email is present for admin checks
    if (!data.email && auth.currentUser?.email) {
      data.email = auth.currentUser.email;
    }
    // Elevate known Super Admin email
    if (isSuperAdminEmail(data.email || auth.currentUser?.email)) {
      data.role = data.role || "super_admin";
      data.status = "approved";
      data.accountStatus = "approved";
      data.verified = true;
    }
    return data;
  }

  // No Firestore document — common if Super Admin was created in Firebase Console
  const fbUser = auth.currentUser;
  if (fbUser && fbUser.uid === uid) {
    const email = (fbUser.email || "").toLowerCase().trim();
    const isSuper = isSuperAdminEmail(email);

    const synthetic = {
      uid,
      name: fbUser.displayName || (isSuper ? "Super Administrator" : "User"),
      email,
      phone: "",
      district: "",
      gender: "",
      role: isSuper ? "super_admin" : "Young Scientist",
      profile: {},
      avatarUrl: fbUser.photoURL || null,
      status: "approved",
      accountStatus: "approved",
      verified: true,
      joinedAt: null
    };

    // Persist so next login is normal
    try {
      await setDoc(ref, {
        ...synthetic,
        joinedAt: serverTimestamp()
      }, { merge: true });
    } catch (err) {
      console.warn("Could not auto-create user profile:", err);
    }

    return synthetic;
  }

  return null;
}

export async function sendResetEmail(email) {
  return await sendPasswordResetEmail(auth, email);
}
