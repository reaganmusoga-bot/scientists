/* ============================================================
   SciPool UG — Data layer
   Innovations, users, challenges, admin helpers.
   Research lifecycle (government-controlled):
     1. submitted          — researcher uploads; SHA-256 issued;
                             only matching Sector Desk (+ Super Admin view)
     2. sector_review      — Sector Desk reviewing
     3. regulatory_review  — forwarded to Regulatory Body
     4. protected          — Regulatory issued ownership certificate;
                             researcher notified
     5. published          — Sector Desk publishes for public /
                             approved investors
   Super Admin may VIEW all unpublished stages but must NOT publish.
   ============================================================ */

import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, orderBy, serverTimestamp, increment, onSnapshot, limit,
  writeBatch
} from "firebase/firestore";
import { db } from "./firebase.js";
import { uploadToCloudinary } from "./cloudinary.js";
import { computeSHA256FromDataURL } from "./hash.js";
import { generateCertificate } from "./certificate.js";

/* 12 official national sectors — one desk account each */
export const SECTOR_DESKS = [
  "Health and Pharmaceuticals",
  "Medical Devices and Diagnostics",
  "Biotechnology",
  "Agriculture and Agro processing",
  "Engineering and Manufacturing",
  "Renewable Energy",
  "Robotics and Automation",
  "ICT and Artificial Intelligence",
  "Environmental Technologies",
  "Construction and Transport Tech",
  "Defence, Security and Public Safety Research",
  "Financial Technology and Economic Innovation"
];

export const RESEARCH_PIPELINE = [
  "submitted",
  "sector_review",
  "regulatory_review",
  "protected",
  "published"
];

/* ============================================================
   Verification code generator
   Format: SPUG-XXXX-XXXX
   ============================================================ */
function generateVerificationCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 8; i++) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `SPUG-${code.slice(0, 4)}-${code.slice(4)}`;
}

/* ---------- Innovations ---------- */

export async function loadInnovations() {
  const q = query(collection(db, "innovations"), orderBy("createdAt", "desc"));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export function subscribeInnovations(cb) {
  const q = query(collection(db, "innovations"), orderBy("createdAt", "desc"));
  return onSnapshot(q, snap => {
    cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }, err => console.warn("subscribeInnovations error", err));
}

async function uploadInnovationMedia(itemId, mediaArray) {
  const uploaded = [];
  for (const m of mediaArray) {
    const blob = await (await fetch(m.data)).blob();
    const file = new File([blob], m.name, { type: m.type || "application/octet-stream" });
    const result = await uploadToCloudinary(file);
    uploaded.push({
      url: result.url,
      publicId: result.publicId,
      name: result.name,
      size: result.size,
      type: result.type,
      provider: "cloudinary"
    });
  }
  return uploaded;
}

/**
 * Researcher upload.
 * Always starts as adminStatus: "submitted", visibility: "private".
 * SHA-256 is issued immediately. Certificate is generated only later
 * when Regulatory marks the item "protected".
 */
export async function createInnovation(payload, mediaArray, uid) {
  const collRef = collection(db, "innovations");
  const newDocRef = doc(collRef);
  const id = newDocRef.id;

  // ---------- 1. Hash each file individually ----------
  const filesMeta = [];
  const individualHashes = [];

  if (mediaArray && mediaArray.length > 0) {
    for (const item of mediaArray) {
      let fileHash = "hash-unavailable";
      try {
        fileHash = await computeSHA256FromDataURL(item.data);
        individualHashes.push(fileHash);
      } catch (err) {
        console.warn(`Hash failed for ${item.name}:`, err);
      }
      filesMeta.push({
        name: item.name || "attachment",
        size: item.size || 0,
        type: item.type || "",
        hash: fileHash
      });
    }
  }

  // ---------- 2. Master hash ----------
  let masterHash = "no-file";
  if (individualHashes.length > 0) {
    const concat = individualHashes.join("|");
    const bytes = new TextEncoder().encode(concat);
    const buffer = await crypto.subtle.digest("SHA-256", bytes);
    const arr = Array.from(new Uint8Array(buffer));
    masterHash = arr.map(b => b.toString(16).padStart(2, "0")).join("");
  }

  // ---------- 3. Verification code ----------
  const verificationCode = generateVerificationCode();

  // ---------- 4. Upload media ----------
  const media = await uploadInnovationMedia(id, mediaArray);

  // ---------- 5. Save to Firestore (pipeline start) ----------
  await setDoc(newDocRef, {
    ...payload,
    hash: masterHash,
    hashAlgorithm: "SHA-256",
    hashComputedAt: new Date().toISOString(),
    verificationCode,
    files: filesMeta,
    fileCount: filesMeta.length,
    media,
    uid: uid || null,
    status: "Submitted",
    adminStatus: "submitted",          // pipeline stage
    visibility: "private",             // not public until published
    publishedAt: null,
    sectorReviewedAt: null,
    regulatoryReviewedAt: null,
    protectedAt: null,
    pipelineHistory: [
      { stage: "submitted", at: new Date().toISOString(), by: payload.email || "researcher" }
    ],
    views: 0, saves: 0, contacted: 0,
    createdAt: serverTimestamp()
  });

  return id;
}

export async function deleteInnovation(itemId) {
  await deleteDoc(doc(db, "innovations", itemId));
}

export async function trackStat(itemId, field) {
  try {
    await updateDoc(doc(db, "innovations", itemId), { [field]: increment(1) });
  } catch (e) { console.warn("trackStat failed", e); }
}

/* ---------- Pipeline transitions ---------- */

/**
 * Sector Desk: take ownership of a submitted item → sector_review
 */
export async function advanceToSectorReview(itemId, deskEmail) {
  await updateDoc(doc(db, "innovations", itemId), {
    adminStatus: "sector_review",
    sectorReviewedAt: serverTimestamp(),
    sectorDeskEmail: deskEmail || null,
    pipelineHistory: incrementHistory("sector_review", deskEmail)
  });
}

/**
 * Sector Desk: forward to Regulatory Body
 */
export async function forwardToRegulatory(itemId, deskEmail, notes) {
  const ref = doc(db, "innovations", itemId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("Submission not found");
  const data = snap.data();
  const history = Array.isArray(data.pipelineHistory) ? data.pipelineHistory : [];
  history.push({
    stage: "regulatory_review",
    at: new Date().toISOString(),
    by: deskEmail || "sector_desk",
    notes: notes || ""
  });
  await updateDoc(ref, {
    adminStatus: "regulatory_review",
    regulatoryForwardedAt: serverTimestamp(),
    sectorDeskNotes: notes || "",
    pipelineHistory: history
  });
}

/**
 * Regulatory Body: confirm ownership → protected
 * Issues the ownership certificate and records it on the document.
 * Researcher is notified via a simple notification record.
 */
export async function markProtected(itemId, regulatorEmail, organisation) {
  const ref = doc(db, "innovations", itemId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("Submission not found");
  const data = snap.data();

  const history = Array.isArray(data.pipelineHistory) ? data.pipelineHistory : [];
  history.push({
    stage: "protected",
    at: new Date().toISOString(),
    by: regulatorEmail || "regulatory",
    organisation: organisation || ""
  });

  // Generate ownership certificate now (not at submit time)
  let certificateMeta = null;
  try {
    const now = new Date();
    const issuedDate = now.toISOString().slice(0, 10);
    const shortId = itemId.slice(-6).toUpperCase();
    const primary = (data.files && data.files[0]) || { name: "—", size: 0 };

    certificateMeta = {
      title: data.title || "—",
      author: data.author || "—",
      email: data.email || "—",
      university: data.university || "—",
      department: data.course || "—",
      fileName: primary.name,
      fileSize: primary.size,
      hash: data.hash || "—",
      verificationCode: data.verificationCode || "—",
      timestampAnchor: "SciPool UG Regulatory Protection",
      anchoredAt: now.toISOString(),
      submissionId: itemId,
      verifyUrl: `https://scientists-mocha.vercel.app/verify?code=${data.verificationCode || ""}`,
      issuedAt: now.toISOString(),
      certificateId: `CERT-${issuedDate}-${shortId}`,
      issuedBy: organisation || "Regulatory Body",
      issuedByEmail: regulatorEmail || ""
    };

    // Fire-and-forget client-side PDF generation if available
    if (typeof generateCertificate === "function") {
      try { generateCertificate(certificateMeta); } catch (_) {}
    }
  } catch (certErr) {
    console.warn("Certificate generation failed:", certErr);
  }

  await updateDoc(ref, {
    adminStatus: "protected",
    protectedAt: serverTimestamp(),
    regulatorEmail: regulatorEmail || null,
    regulatorOrganisation: organisation || null,
    ownershipCertificate: certificateMeta,
    pipelineHistory: history,
    // Keep visibility private until Sector Desk publishes
    visibility: "private"
  });

  // Notify the researcher
  try {
    await addDoc(collection(db, "notifications"), {
      toEmail: data.email,
      toUid: data.uid || null,
      type: "ownership_protected",
      title: "Your research is now protected",
      body: `Your submission "${data.title || "Untitled"}" has been confirmed by the Regulatory Body. You may download your ownership certificate from your dashboard.`,
      innovationId: itemId,
      verificationCode: data.verificationCode || null,
      read: false,
      createdAt: serverTimestamp()
    });
  } catch (nErr) {
    console.warn("Notification write failed:", nErr);
  }
}

/**
 * Sector Desk: publish the protected research for public / approved investors
 * Super Admin is NOT allowed to call this (enforced in UI).
 */
export async function publishInnovation(itemId, deskEmail) {
  const ref = doc(db, "innovations", itemId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("Submission not found");
  const data = snap.data();

  if (data.adminStatus !== "protected") {
    throw new Error("Only protected research can be published. Current status: " + (data.adminStatus || "unknown"));
  }

  const history = Array.isArray(data.pipelineHistory) ? data.pipelineHistory : [];
  history.push({
    stage: "published",
    at: new Date().toISOString(),
    by: deskEmail || "sector_desk"
  });

  await updateDoc(ref, {
    adminStatus: "published",
    status: "Published",
    visibility: "public",
    publishedAt: serverTimestamp(),
    publishedBy: deskEmail || null,
    pipelineHistory: history
  });
}

/** Helper used when we only have the stage name (for simple advances) */
function incrementHistory(stage, by) {
  // Firestore cannot do arrayUnion with a computed object easily in all SDKs;
  // callers that need full history should read-modify-write.
  // This is a placeholder; real updates above do proper history.
  return [{ stage, at: new Date().toISOString(), by: by || "system" }];
}

/* ---------- Saved / Shortlist ---------- */

export async function loadSaved(uid) {
  const snap = await getDocs(collection(db, "users", uid, "saved"));
  return snap.docs.map(d => d.id);
}

export function subscribeSaved(uid, cb) {
  return onSnapshot(collection(db, "users", uid, "saved"), snap => {
    cb(snap.docs.map(d => d.id));
  });
}

export async function addSaved(uid, itemId) {
  await setDoc(doc(db, "users", uid, "saved", itemId), { savedAt: serverTimestamp() });
  await trackStat(itemId, "saves");
}

export async function removeSaved(uid, itemId) {
  await deleteDoc(doc(db, "users", uid, "saved", itemId));
  try {
    await updateDoc(doc(db, "innovations", itemId), { saves: increment(-1) });
  } catch (e) { /* ignore */ }
}

/* ---------- Users directory ---------- */

export async function listUsers() {
  const snap = await getDocs(collection(db, "users"));
  return snap.docs.map(d => d.data());
}

export async function getUserByEmail(email) {
  const q = query(collection(db, "users"), where("email", "==", email), limit(1));
  const snap = await getDocs(q);
  return snap.empty ? null : snap.docs[0].data();
}

/* ---------- Admin: innovations ---------- */

export async function setFeatured(itemId, featured) {
  await updateDoc(doc(db, "innovations", itemId), {
    featured: !!featured,
    featuredAt: featured ? serverTimestamp() : null
  });
}

export async function setEditorPick(itemId, editorPick) {
  await updateDoc(doc(db, "innovations", itemId), {
    editorPick: !!editorPick,
    editorPickAt: editorPick ? serverTimestamp() : null
  });
}

export async function setAdminStatus(itemId, status) {
  await updateDoc(doc(db, "innovations", itemId), { adminStatus: status });
}

export async function setAdminNotes(itemId, notes) {
  await updateDoc(doc(db, "innovations", itemId), { adminNotes: String(notes || "") });
}

export async function getInnovationsByAuthor(email) {
  const q = query(collection(db, "innovations"), where("email", "==", email));
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

/* ---------- Admin: users ---------- */

export async function verifyUser(uid, verified) {
  await updateDoc(doc(db, "users", uid), { verified: !!verified });
}

export async function featureUser(uid, featured) {
  await updateDoc(doc(db, "users", uid), {
    featured: !!featured,
    featuredAt: featured ? serverTimestamp() : null
  });
}

export async function suspendUser(uid, suspended) {
  await updateDoc(doc(db, "users", uid), { suspended: !!suspended });
}

export async function setUserAdminNotes(uid, notes) {
  await updateDoc(doc(db, "users", uid), { adminNotes: String(notes || "") });
}

export async function listAllUsersWithStats() {
  const usersSnap = await getDocs(collection(db, "users"));
  const users = usersSnap.docs.map(d => ({ uid: d.id, ...d.data() }));
  const innovSnap = await getDocs(collection(db, "innovations"));
  const innovs = innovSnap.docs.map(d => d.data());
  return users.map(u => {
    const mine = innovs.filter(i => i.email === u.email);
    return {
      ...u,
      submissionCount: mine.length,
      avgTrl: mine.length ? (mine.reduce((s, i) => s + (i.trl || 0), 0) / mine.length).toFixed(1) : "–",
      lastSubmission: mine.length
        ? mine.map(i => i.createdAt?.toDate?.() || new Date(0)).sort((a, b) => b - a)[0]
        : null
    };
  }).sort((a, b) => b.submissionCount - a.submissionCount);
}

/* ============================================================
   Visibility helpers used by the front-end
   ============================================================ */

/**
 * Returns true if this innovation should be visible to the given user
 * (or to anonymous public when user is null).
 */
export function isVisibleToUser(item, user) {
  if (!item) return false;
  const status = (item.adminStatus || "submitted").toLowerCase();

  // Published items are public
  if (status === "published" || item.visibility === "public") return true;

  // Not signed in → only published
  if (!user) return false;

  const email = (user.email || "").toLowerCase();
  const role = (user.role || "").toLowerCase();

  // Super Admin / platform admin can view everything
  if (email === "admin@gmail.com" || role === "super_admin" || role === "super admin") return true;
  if (user.role === "Government / Policy" && (user.verified || user.status === "approved")) return true;

  // Author always sees their own work
  if (item.email && item.email.toLowerCase() === email) return true;

  // Sector Desk sees items in their sector at submitted / sector_review / protected stages
  if (role === "sector_desk" || role === "sector desk") {
    const deskSector = user.sector || user.profile?.sector || "";
    if (deskSector && item.sector === deskSector) {
      return ["submitted", "sector_review", "protected", "regulatory_review"].includes(status);
    }
  }

  // Regulatory sees items in regulatory_review (and optionally protected)
  if (role === "regulatory" || role === "regulatory body" || role === "regulator") {
    return ["regulatory_review", "protected"].includes(status);
  }

  return false;
}

/**
 * Filter a list of innovations for public browse / homepage.
 * Only "published" items appear for ordinary users / anonymous.
 */
export function filterPublicInnovations(items) {
  return (items || []).filter(i => {
    const s = (i.adminStatus || "").toLowerCase();
    return s === "published" || i.visibility === "public";
  });
}

/* ============================================================
   CHALLENGES
   ============================================================ */

export function subscribeChallenges(cb) {
  const q = query(collection(db, "challenges"), orderBy("createdAt", "desc"));
  return onSnapshot(q, snap => {
    cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }, err => console.warn("subscribeChallenges error", err));
}

export async function createChallenge(payload) {
  const collRef = collection(db, "challenges");
  const docRef = await addDoc(collRef, {
    title: payload.title || "",
    description: payload.description || "",
    sector: payload.sector || "",
    postedBy: payload.postedBy || "",
    postedByEmail: payload.postedByEmail || "",
    postedByUid: payload.postedByUid || null,
    postedByRole: payload.postedByRole || "",
    deadline: payload.deadline || null,
    prize: payload.prize || null,
    status: "open",
    solutions: 0,
    shortlisted: 0,
    createdAt: serverTimestamp()
  });
  return docRef.id;
}

export async function updateChallengeStatus(challengeId, status) {
  await updateDoc(doc(db, "challenges", challengeId), { status });
}

export async function deleteChallenge(challengeId) {
  await deleteDoc(doc(db, "challenges", challengeId));
}
