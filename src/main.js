import "./firebase.js";
import "./app.js";
import "./verify.js";

// Tell app.js that Firebase has been initialized
window.dispatchEvent(new Event("firebase-ready"));

// Expose the certificate generator for testing (optional)
import { generateCertificate } from "./certificate.js";
window.generateCertificate = generateCertificate;

/* ============================================================
   SciPool UG — Government-Controlled Configuration
   ============================================================ */

/**
 * Super Administrator credentials (fixed email, changeable password)
 * Only this account can:
 *  - Approve Investor / Government accounts
 *  - Create the 12 Sector Desk accounts
 *  - Create Regulatory Body accounts
 */
export const SUPER_ADMIN = {
  email: "admin@gmail.com",
  // Initial password (must be changed on first login in production)
  defaultPassword: "111111",
  role: "super_admin"
};

/**
 * The 12 official national sectors.
 * Each sector will have its own desk account created by Super Admin.
 */
export const SECTORS = [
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

/**
 * Role hierarchy and permissions
 */
export const ROLES = {
  YOUNG_SCIENTIST: "young_scientist",
  CHAPTER: "chapter",
  INVESTOR: "investor",           // requires Super Admin approval
  GOVERNMENT: "government",       // requires Super Admin approval
  SECTOR_DESK: "sector_desk",     // created by Super Admin
  REGULATORY: "regulatory",       // created by Super Admin
  SUPER_ADMIN: "super_admin"
};

/**
 * Account status values
 */
export const ACCOUNT_STATUS = {
  PENDING: "pending",             // waiting for Super Admin approval
  APPROVED: "approved",
  REJECTED: "rejected",
  ACTIVE: "active"
};

/**
 * Research / Innovation lifecycle statuses
 * Flow:
 *   submitted → sector_review → regulatory_review → protected → published
 */
export const RESEARCH_STATUS = {
  SUBMITTED: "submitted",                 // just uploaded, SHA-256 generated
  SECTOR_REVIEW: "sector_review",         // only visible to matching sector desk + super admin
  FORWARDED_TO_REGULATORY: "forwarded_to_regulatory",
  REGULATORY_REVIEW: "regulatory_review",
  PROTECTED: "protected",                 // ownership certificate issued
  PUBLISHED: "published",                 // visible to approved investors / government / public
  REJECTED: "rejected"
};

/**
 * National commercialisation pipeline (order is fixed)
 * Note: Validate is now stage 3, Protect is stage 4
 */
export const PIPELINE_STAGES = [
  {
    id: 1,
    name: "Identify",
    description: "Discovery of promising student and early-career research through university chapters, national challenges and direct submission. Researchers receive an immediate SHA-256 timestamped hash upon upload."
  },
  {
    id: 2,
    name: "Organise",
    description: "Sector desks classify, catalogue and assign the submission to the correct technical domain among the 12 national sectors."
  },
  {
    id: 3,
    name: "Validate",
    description: "Technical review by sector professionals and academics to confirm scientific merit, originality and readiness."
  },
  {
    id: 4,
    name: "Protect",
    description: "Regulatory body verifies ownership, generates the official legal certificate of authorship and IP protection, then returns the work for publication."
  },
  {
    id: 5,
    name: "Incubate",
    description: "Selected innovations enter structured incubation with mentorship, prototyping support and business development."
  },
  {
    id: 6,
    name: "Finance",
    description: "Linkage to national investment funds, grants, angel investors and government challenge prizes."
  },
  {
    id: 7,
    name: "Commercialise",
    description: "Business model refinement, market testing and preparation for industry uptake."
  },
  {
    id: 8,
    name: "Manufacture",
    description: "Partnerships with local manufacturers and technology transfer centres to produce at scale."
  },
  {
    id: 9,
    name: "Scale Up",
    description: "National and regional market expansion, export readiness and continuous improvement."
  }
];

/* ============================================================
   Access Control Helpers
   These should be used throughout app.js
   ============================================================ */

/**
 * Returns true only for the hard-coded Super Admin email
 */
export function isSuperAdmin(user) {
  return user && user.email && user.email.toLowerCase() === SUPER_ADMIN.email.toLowerCase();
}

/**
 * Roles that can self-register and immediately use the platform
 */
export function canSelfRegister(role) {
  return [
    ROLES.YOUNG_SCIENTIST,
    ROLES.CHAPTER
  ].includes(role);
}

/**
 * Roles that require Super Admin approval before full access
 */
export function requiresApproval(role) {
  return [
    ROLES.INVESTOR,
    ROLES.GOVERNMENT
  ].includes(role);
}

/**
 * Can this user view unpublished research?
 * - Super Admin: yes (read-only)
 * - Matching Sector Desk: yes
 * - Regulatory: yes (when forwarded)
 * - Everyone else: no
 */
export function canViewUnpublished(user, research) {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;

  if (user.role === ROLES.SECTOR_DESK && user.sector === research.sector) {
    return true;
  }

  if (user.role === ROLES.REGULATORY &&
      (research.status === RESEARCH_STATUS.FORWARDED_TO_REGULATORY ||
       research.status === RESEARCH_STATUS.REGULATORY_REVIEW ||
       research.status === RESEARCH_STATUS.PROTECTED)) {
    return true;
  }

  return false;
}

/**
 * Can this user publish research? (only Sector Desk after regulatory protection)
 */
export function canPublish(user, research) {
  if (!user) return false;
  if (isSuperAdmin(user)) return false; // Super Admin cannot publish

  return (
    user.role === ROLES.SECTOR_DESK &&
    user.sector === research.sector &&
    research.status === RESEARCH_STATUS.PROTECTED
  );
}

/**
 * Can this user post challenges?
 * Only approved Investor or Government accounts
 */
export function canPostChallenge(user) {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;

  return (
    (user.role === ROLES.INVESTOR || user.role === ROLES.GOVERNMENT) &&
    user.status === ACCOUNT_STATUS.APPROVED
  );
}

/**
 * Can this user browse the full published pool and contact innovators?
 */
export function canBrowseFullPool(user) {
  if (!user) return false; // public sees only limited preview

  if (isSuperAdmin(user)) return true;
  if (user.role === ROLES.YOUNG_SCIENTIST || user.role === ROLES.CHAPTER) return true;
  if (user.role === ROLES.SECTOR_DESK || user.role === ROLES.REGULATORY) return true;

  // Investor / Government need approval
  return (
    (user.role === ROLES.INVESTOR || user.role === ROLES.GOVERNMENT) &&
    user.status === ACCOUNT_STATUS.APPROVED
  );
}

/* ============================================================
   Research Submission Flow Helpers
   ============================================================ */

/**
 * Called immediately after a Young Scientist submits research.
 * - Generates / stores SHA-256 hash (already done by existing code)
 * - Sets status to SUBMITTED → SECTOR_REVIEW
 * - Routes exclusively to the matching Sector Desk
 * - Super Admin can see it but cannot publish
 */
export function getInitialResearchPayload(submission, author) {
  return {
    ...submission,
    authorId: author.uid,
    authorName: author.displayName || author.name,
    authorEmail: author.email,
    status: RESEARCH_STATUS.SECTOR_REVIEW,
    submittedAt: new Date().toISOString(),
    hash: submission.hash,                    // SHA-256 already computed
    sector: submission.sector,                // must be one of the 12
    visibleTo: ["super_admin", `sector:${submission.sector}`],
    published: false,
    certificateIssued: false,
    certificateId: null,
    regulatoryNotes: null,
    sectorReviewNotes: null
  };
}

/**
 * Sector Desk forwards meritorious work to Regulatory Body
 */
export function forwardToRegulatory(researchId, sectorDeskUser, notes = "") {
  if (sectorDeskUser.role !== ROLES.SECTOR_DESK) {
    throw new Error("Only Sector Desk accounts may forward to Regulatory");
  }
  return {
    status: RESEARCH_STATUS.FORWARDED_TO_REGULATORY,
    sectorReviewNotes: notes,
    forwardedAt: new Date().toISOString(),
    forwardedBy: sectorDeskUser.uid
  };
}

/**
 * Regulatory Body issues ownership certificate and returns to Sector Desk
 */
export async function issueProtectionCertificate(research, regulatoryUser) {
  if (regulatoryUser.role !== ROLES.REGULATORY) {
    throw new Error("Only Regulatory Body accounts may issue certificates");
  }

  // Use the existing certificate generator
  const cert = await generateCertificate({
    title: research.title,
    author: research.authorName,
    university: research.university,
    sector: research.sector,
    hash: research.hash,
    submittedAt: research.submittedAt,
    protectedAt: new Date().toISOString()
  });

  return {
    status: RESEARCH_STATUS.PROTECTED,
    certificateIssued: true,
    certificateId: cert.id || cert.hash,
    certificateUrl: cert.url || null,
    protectedAt: new Date().toISOString(),
    protectedBy: regulatoryUser.uid,
    // Notify the researcher
    notification: {
      type: "certificate_issued",
      title: "Ownership Certificate Issued",
      body: `Your research "${research.title}" has been verified and protected. You can download your official certificate.`,
      researchId: research.id,
      certificateId: cert.id || cert.hash
    }
  };
}

/**
 * Sector Desk publishes after regulatory protection
 */
export function publishResearch(research, sectorDeskUser) {
  if (!canPublish(sectorDeskUser, research)) {
    throw new Error("Only the matching Sector Desk may publish after regulatory protection");
  }
  return {
    status: RESEARCH_STATUS.PUBLISHED,
    published: true,
    publishedAt: new Date().toISOString(),
    publishedBy: sectorDeskUser.uid
  };
}

/* ============================================================
   Route handling — /verify/:id
   Ensures the verify view shows instead of the homepage
   when the URL starts with /verify.
   ============================================================ */

window.__SCIPOOL_VERIFY_MODE__ = false;

function routeToVerifyIfNeeded() {
  const path = window.location.pathname;
  if (!path.startsWith("/verify")) {
    window.__SCIPOOL_VERIFY_MODE__ = false;
    return false;
  }

  window.__SCIPOOL_VERIFY_MODE__ = true;

  // Hide every view, show only the verify view
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  const el = document.getElementById("view-verify");
  if (el) el.classList.add("active");

  // Hide sticky mobile CTA on verify pages
  const sticky = document.getElementById("mobile-sticky-cta");
  if (sticky) sticky.style.display = "none";

  return true;
}

// Run immediately
routeToVerifyIfNeeded();

// Re-run on browser back/forward
window.addEventListener("popstate", routeToVerifyIfNeeded);

// Also re-check after Firebase auth settles — this is the critical one,
// because app.js calls swapHomeView() when auth resolves.
window.addEventListener("firebase-ready", () => {
  setTimeout(routeToVerifyIfNeeded, 0);
});

// And once more after a short delay, as a safety net
setTimeout(routeToVerifyIfNeeded, 500);

/* ============================================================
   Global exposure for app.js and other modules
   ============================================================ */
window.SCIPOOL = {
  SUPER_ADMIN,
  SECTORS,
  ROLES,
  ACCOUNT_STATUS,
  RESEARCH_STATUS,
  PIPELINE_STAGES,
  isSuperAdmin,
  canSelfRegister,
  requiresApproval,
  canViewUnpublished,
  canPublish,
  canPostChallenge,
  canBrowseFullPool,
  getInitialResearchPayload,
  forwardToRegulatory,
  issueProtectionCertificate,
  publishResearch
};

console.info("[SciPool UG] Government-controlled configuration loaded. Super Admin:", SUPER_ADMIN.email);
