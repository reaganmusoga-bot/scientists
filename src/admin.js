/* ============================================================
   SciPool UG — Admin Dashboard
   Submissions moderation, researcher management, featuring.
   Super Admin: admin@gmail.com (primary)
   Legacy admin email retained for compatibility.
   ============================================================ */

import {
  setFeatured, setEditorPick, setAdminStatus, setAdminNotes,
  verifyUser, featureUser, suspendUser, setUserAdminNotes,
  listAllUsersWithStats, deleteInnovation, listUsers,
  forwardToRegulatory, markProtected, publishInnovation,
  advanceToSectorReview
} from "./data.js";
import {
  collection, query, where, getDocs, writeBatch, doc, setDoc, updateDoc, serverTimestamp
} from "firebase/firestore";
import { initializeApp, getApp, getApps } from "firebase/app";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signOut as secondarySignOut
} from "firebase/auth";
import { db } from "./firebase.js";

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

/**
 * Research lifecycle (government-controlled):
 * 1. submitted          — researcher uploads; SHA-256 issued; only matching Sector Desk (+ Super Admin view)
 * 2. sector_review      — Sector Desk reviewing
 * 3. regulatory_review  — forwarded to Regulatory Body
 * 4. protected          — Regulatory issued ownership certificate; researcher notified
 * 5. published          — Sector Desk publishes for public / approved investors
 * Super Admin may VIEW all unpublished stages but must NOT publish.
 */
export const RESEARCH_PIPELINE = [
  "submitted",
  "sector_review",
  "regulatory_review",
  "protected",
  "published"
];

/* ============================================================
   STATE
   ============================================================ */

let adminState = {
  tab: "submissions",
  submissionsQuery: "",
  submissionsFilter: "all",
  researchersQuery: "",
  researchersFilter: "all",
  cachedUsers: null,
  currentInnovations: [],
  // Primary Super Admin (government-controlled). Email is fixed.
  superAdminEmail: "admin@gmail.com",
  // Optional additional admin emails (legacy / operators)
  adminEmails: ["admin@gmail.com", "reaganmusoga@gmail.com"]
};

/* ============================================================
   EXPORTS
   ============================================================ */

/**
 * Super Admin only (platform control — approvals, create desks).
 */
export function isSuperAdmin(user) {
  if (!user) return false;
  const email = String(user.email || "").toLowerCase().trim();
  if (email === adminState.superAdminEmail.toLowerCase()) return true;
  if (adminState.adminEmails.some(e => e.toLowerCase() === email)) return true;
  const role = String(user.role || "").toLowerCase();
  return role === "super_admin" || role === "super admin";
}

export function isSectorDesk(user) {
  const role = String(user?.role || "").toLowerCase();
  return role === "sector_desk" || role === "sector desk";
}

export function isRegulatory(user) {
  const role = String(user?.role || "").toLowerCase();
  return role === "regulatory" || role === "regulatory body" || role === "regulator";
}

/**
 * Anyone who may open the moderation workspace (Admin nav).
 * Super Admin + Sector Desk + Regulatory.
 */
export function isAdmin(user) {
  return isSuperAdmin(user) || isSectorDesk(user) || isRegulatory(user);
}

export function setAdminInnovations(items) {
  adminState.currentInnovations = items;
}

/* ============================================================
   HELPERS
   ============================================================ */

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  }[c]));
}

function flash(msg) {
  const el = document.createElement("div");
  el.textContent = msg;
  el.style.cssText = `
    position:fixed; bottom:24px; left:50%; transform:translateX(-50%);
    background:var(--charcoal); color:var(--gold); padding:10px 22px;
    border-radius:24px; font-weight:800; font-size:13px; z-index:9999;
    box-shadow:0 8px 24px rgba(0,0,0,0.3); letter-spacing:0.5px;
  `;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2200);
}

function openModalSafe(html) {
  if (typeof window.openModal === "function") {
    window.openModal(html);
  } else {
    console.error("window.openModal is not defined. Expose it in app.js.");
    alert("Modal system not available. Check console.");
  }
}

function closeModalSafe() {
  if (typeof window.closeModal === "function") {
    window.closeModal();
  }
}

/* ============================================================
   MAIN RENDER
   ============================================================ */

export function renderAdminDashboard() {
  const container = document.getElementById("view-admin");
  if (!container) return;

  const user = (typeof window !== "undefined" && window.CURRENT_USER) ? window.CURRENT_USER : null;
  const superA = isSuperAdmin(user);
  const desk = isSectorDesk(user);
  const reg = isRegulatory(user);
  const deskSector = (user && (user.sector || user.profile?.sector)) || "";

  // Staff only need the queue tab
  if ((desk || reg) && !["submissions"].includes(adminState.tab)) {
    adminState.tab = "submissions";
  }

  let titleHtml = `Platform <span>Administration</span>`;
  let subtitle = "Manage every submission, every researcher, and what gets featured on the homepage. Super Admin controls account approvals and sector desks.";
  if (desk) {
    titleHtml = `Sector Desk <span>${esc(deskSector || "Queue")}</span>`;
    subtitle = "You only receive research in your assigned sector. Review it, forward to the Regulatory Body, then publish after ownership is protected.";
  } else if (reg) {
    titleHtml = `Regulatory <span>Body</span>`;
    subtitle = "You receive research forwarded from all sector desks. Confirm ownership, issue the protection certificate, and return the work to the sector desk for publishing.";
  }

  const tabBtns = [];
  tabBtns.push(`<button data-admin-tab="submissions" class="${adminState.tab === "submissions" ? "active" : ""}">${desk ? "My sector queue" : reg ? "Regulatory queue" : "Submissions"}</button>`);
  if (superA) {
    tabBtns.push(`<button data-admin-tab="researchers" class="${adminState.tab === "researchers" ? "active" : ""}">Researchers</button>`);
    tabBtns.push(`<button data-admin-tab="featured" class="${adminState.tab === "featured" ? "active" : ""}">Featured</button>`);
    tabBtns.push(`<button data-admin-tab="approvals" class="${adminState.tab === "approvals" ? "active" : ""}">Approvals</button>`);
    tabBtns.push(`<button data-admin-tab="desks" class="${adminState.tab === "desks" ? "active" : ""}">Sector desks &amp; Regulators</button>`);
  }

  container.innerHTML = `
    <div class="chapter-header" style="margin-bottom:22px;">
      <h2>${titleHtml}</h2>
      <p>${subtitle}</p>
    </div>

    <div class="tab-switch" id="admin-tabs" style="flex-wrap:wrap;">
      ${tabBtns.join("")}
    </div>

    <div id="admin-tab-content"></div>
  `;

  container.querySelectorAll("[data-admin-tab]").forEach(btn => {
    btn.addEventListener("click", () => {
      adminState.tab = btn.dataset.adminTab;
      renderAdminDashboard();
    });
  });

  const content = document.getElementById("admin-tab-content");
  if (adminState.tab === "submissions") renderSubmissionsTab(content);
  else if (adminState.tab === "researchers" && superA) renderResearchersTab(content);
  else if (adminState.tab === "approvals" && superA) renderApprovalsTab(content);
  else if (adminState.tab === "desks" && superA) renderDesksTab(content);
  else if (adminState.tab === "featured" && superA) renderFeaturedTab(content);
  else renderSubmissionsTab(content);
}

/* ============================================================
   TAB 1: SUBMISSIONS
   ============================================================ */

function renderSubmissionsTab(el) {
  const all = adminState.currentInnovations;
  const stats = {
    total: all.length,
    featured: all.filter(i => i.featured).length,
    pending: all.filter(i => !i.adminStatus || i.adminStatus === "pending" || i.adminStatus === "submitted").length,
    disputed: all.filter(i => i.adminStatus === "disputed").length,
    archived: all.filter(i => i.adminStatus === "archived").length
  };

  el.innerHTML = `
    <div class="dash-kpis" style="margin-bottom:18px;">
      <div class="dash-kpi"><div class="k-lbl">Total</div><div class="k-val">${stats.total}</div></div>
      <div class="dash-kpi black"><div class="k-lbl">Featured</div><div class="k-val">${stats.featured}</div></div>
      <div class="dash-kpi red"><div class="k-lbl">Pending</div><div class="k-val">${stats.pending}</div></div>
      <div class="dash-kpi red"><div class="k-lbl">Disputed</div><div class="k-val">${stats.disputed}</div></div>
    </div>

    <div class="browse-toolbar" style="margin-bottom:16px;">
      <div class="search-big">
        <input type="text" id="admin-sub-search" placeholder="Search by title, author, university, sector" value="${esc(adminState.submissionsQuery)}" />
      </div>
      <select id="admin-sub-filter">
        ${["all","featured","pending","active","disputed","archived","rejected"].map(f =>
          `<option value="${f}" ${adminState.submissionsFilter === f ? "selected" : ""}>${labelForFilter(f)}</option>`
        ).join("")}
      </select>
      <button class="btn btn-sm btn-outline" id="admin-export-sub" type="button">Export CSV</button>
    </div>

    <div class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Featured</th>
            <th>Title</th>
            <th>Author</th>
            <th>University</th>
            <th>Sector</th>
            <th>TRL</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody id="admin-sub-tbody"></tbody>
      </table>
    </div>
  `;

  document.getElementById("admin-sub-search").addEventListener("input", e => {
    adminState.submissionsQuery = e.target.value;
    paintSubmissionRows();
  });
  document.getElementById("admin-sub-filter").addEventListener("change", e => {
    adminState.submissionsFilter = e.target.value;
    paintSubmissionRows();
  });
  document.getElementById("admin-export-sub").addEventListener("click", exportSubmissionsCSV);

  paintSubmissionRows();
}

function labelForFilter(f) {
  return {
    all: "All submissions",
    featured: "Featured only",
    pending: "Pending review",
    active: "Active",
    disputed: "Disputed ownership",
    archived: "Archived",
    rejected: "Rejected"
  }[f] || f;
}

function paintSubmissionRows() {
  const tbody = document.getElementById("admin-sub-tbody");
  if (!tbody) return;

  let list = adminState.currentInnovations.slice();

  // Role-scoped queues — STRICT enforcement
  const actor = (typeof window !== "undefined" && window.CURRENT_USER) ? window.CURRENT_USER : null;
  if (actor) {
    if (isSectorDesk(actor)) {
      const deskSector = actor.sector || actor.profile?.sector || "";
      list = list.filter(i => {
        if (deskSector && i.sector !== deskSector) return false;
        const s = (i.adminStatus || "submitted").toLowerCase();
        // Inbox: submitted + sector_review; after legalisation: protected (to publish)
        // regulatory_review is with the regulator — desk may still see it read-only if needed
        return ["submitted", "sector_review", "protected"].includes(s);
      });
    } else if (isRegulatory(actor)) {
      list = list.filter(i => {
        const s = (i.adminStatus || "").toLowerCase();
        // Only work waiting for legalisation (all sectors)
        return s === "regulatory_review";
      });
    }
    // Super Admin sees everything
  }

  const q = adminState.submissionsQuery.toLowerCase().trim();
  if (q) {
    list = list.filter(i =>
      ((i.title || "") + " " + (i.author || "") + " " + (i.university || "") + " " + (i.sector || ""))
        .toLowerCase().includes(q)
    );
  }
  const f = adminState.submissionsFilter;
  if (f === "featured") list = list.filter(i => i.featured);
  else if (f === "pending") list = list.filter(i => !i.adminStatus || i.adminStatus === "pending" || i.adminStatus === "submitted");
  else if (f === "active") list = list.filter(i => i.adminStatus === "active");
  else if (f === "disputed") list = list.filter(i => i.adminStatus === "disputed");
  else if (f === "archived") list = list.filter(i => i.adminStatus === "archived");
  else if (f === "rejected") list = list.filter(i => i.adminStatus === "rejected");

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:24px; color:var(--ink-faint);">No submissions match.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(i => `
    <tr data-id="${i.id}">
      <td>
        <button class="btn-tiny ${i.featured ? "yellow" : "outline"}" data-act="toggle-feature" data-id="${i.id}" type="button">
          ${i.featured ? "On" : "Off"}
        </button>
      </td>
      <td>
        <strong style="color:var(--ink);">${esc(i.title || "")}</strong>
        ${i.editorPick ? '<span class="pill published" style="margin-left:6px; font-size:9px;">Editor pick</span>' : ""}
      </td>
      <td>${esc(i.author || "")}</td>
      <td>${esc(i.university || "")}</td>
      <td>${esc(i.sector || "")}</td>
      <td><span class="badge-trl">${i.trl || "?"}</span></td>
      <td>${statusPill(i.adminStatus)}</td>
      <td style="white-space:nowrap;">
        <button class="btn-tiny outline" data-act="view" data-id="${i.id}" type="button">View</button>
        <button class="btn-tiny black" data-act="edit" data-id="${i.id}" type="button">Manage</button>
      </td>
    </tr>
  `).join("");

  tbody.querySelectorAll("[data-act]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.id;
      const act = btn.dataset.act;
      if (act === "toggle-feature") {
        const item = adminState.currentInnovations.find(x => x.id === id);
        if (!item) return;
        const newVal = !item.featured;
        item.featured = newVal;
        btn.classList.toggle("yellow", newVal);
        btn.classList.toggle("outline", !newVal);
        btn.textContent = newVal ? "On" : "Off";
        try {
          await setFeatured(id, newVal);
          flash(newVal ? "Featured" : "Unfeatured");
        } catch (err) {
          console.error(err);
          item.featured = !newVal;
          btn.classList.toggle("yellow", !newVal);
          btn.classList.toggle("outline", newVal);
          btn.textContent = !newVal ? "On" : "Off";
          flash("Update failed");
        }
      } else if (act === "view") {
        if (typeof window.openDrawer === "function") window.openDrawer(id);
      } else if (act === "edit") {
        openManageSubmissionModal(id);
      }
    });
  });
}

function statusPill(status) {
  const s = (status || "submitted").toLowerCase();
  const map = {
    submitted: "background:#FFF4E5;color:#6b3d00;",
    pending: "background:#FFF4E5;color:#6b3d00;",
    active: "background:#E8F3E3;color:#1e3a0f;",
    published: "background:#E8F3E3;color:#1e3a0f;",
    disputed: "background:#FFD9DF;color:#9B0A22;",
    archived: "background:#EEE;color:#555;",
    rejected: "background:#FFE5E9;color:#9B0A22;",
    sector_review: "background:#E8F0FF;color:#1a3a6b;",
    regulatory_review: "background:#F3E8FF;color:#4a1a6b;",
    protected: "background:#E8F3E3;color:#1e3a0f;"
  };
  const label = s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
  return `<span class="pill" style="${map[s] || map.submitted}">${label}</span>`;
}

async function openManageSubmissionModal(id) {
  const item = adminState.currentInnovations.find(x => x.id === id);
  if (!item) {
    console.warn("Manage: item not found", id);
    return;
  }

  const currentStatus = (item.adminStatus || item.status || "submitted").toLowerCase();
  // Who is acting? Prefer window.CURRENT_USER if exposed by app.js
  const actor = (typeof window !== "undefined" && window.CURRENT_USER) ? window.CURRENT_USER : null;
  const actorEmail = (actor?.email || "").toLowerCase();
  const actorRole = (actor?.role || "").toLowerCase();
  const isSuper = isSuperAdmin(actor);
  const isDesk = isSectorDesk(actor);
  const isRegulator = isRegulatory(actor);

  // Pipeline stages shown for reference
  const pipelineStages = RESEARCH_PIPELINE;
  const stageIndex = pipelineStages.indexOf(currentStatus);

  // Action buttons — STRICT by role
  // Sector Desk: start review, forward, publish (only when protected)
  // Regulatory: protect only
  // Super Admin: view only (no forward / protect / publish)
  let pipelineActionsHtml = "";
  if (isDesk && !isSuper) {
    if (currentStatus === "submitted") {
      pipelineActionsHtml += `<button class="btn btn-sm btn-black" id="m-start-review" type="button">Start sector review</button>`;
    }
    if (currentStatus === "submitted" || currentStatus === "sector_review") {
      pipelineActionsHtml += `<button class="btn btn-sm btn-red" id="m-forward-reg" type="button">Forward to Regulatory</button>`;
    }
    if (currentStatus === "protected") {
      pipelineActionsHtml += `<button class="btn btn-sm" id="m-publish" type="button" style="background:var(--gold);color:var(--charcoal);font-weight:800;">Publish for public</button>`;
    }
  }
  if (isRegulator && !isSuper) {
    if (currentStatus === "regulatory_review") {
      pipelineActionsHtml += `<button class="btn btn-sm" id="m-protect" type="button" style="background:#1e3a0f;color:#fff;">Confirm ownership &amp; protect</button>`;
    }
  }
  if (isSuper) {
    pipelineActionsHtml += `<p style="font-size:12px;color:var(--ink-faint);margin:0;">Super Admin has read-only access to the pipeline. Sector Desk publishes; Regulatory protects.</p>`;
  }

  const html = `
    <h3>Manage submission</h3>
    <p style="color:var(--ink-soft); font-size:13px; margin-bottom:16px;">
      ${esc(item.title)} — <strong>${esc(item.author)}</strong> (${esc(item.university)})
      <br/><span style="font-size:12px;">Sector: ${esc(item.sector || "—")} · TRL ${item.trl || "?"}</span>
    </p>

    <div class="section-label">Research pipeline</div>
    <div style="display:flex; flex-wrap:wrap; gap:6px; margin-bottom:14px;">
      ${pipelineStages.map((s, i) => {
        const active = s === currentStatus;
        const done = stageIndex >= 0 && i < stageIndex;
        const style = active
          ? "background:var(--charcoal);color:var(--gold);font-weight:800;"
          : done
            ? "background:#E8F3E3;color:#1e3a0f;"
            : "background:#EEE;color:#777;";
        return `<span class="pill" style="${style} font-size:11px;">${i + 1}. ${s.replace(/_/g, " ")}</span>`;
      }).join("")}
    </div>

    ${pipelineActionsHtml ? `
      <div class="section-label">Pipeline actions</div>
      <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:16px;">
        ${pipelineActionsHtml}
      </div>
    ` : `
      <div class="alert alert-info" style="margin-bottom:14px; font-size:13px;">
        No pipeline actions available for your role at this stage.
        Current status: <strong>${esc(currentStatus)}</strong>
      </div>
    `}

    <div class="section-label">Promotions (homepage)</div>
    <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:16px;">
      <button class="btn btn-sm ${item.featured ? "btn-black" : "btn-outline"}" id="m-toggle-featured" type="button">
        ${item.featured ? "Featured" : "Feature"}
      </button>
      <button class="btn btn-sm ${item.editorPick ? "btn-black" : "btn-outline"}" id="m-toggle-editor" type="button">
        ${item.editorPick ? "Editor's pick" : "Mark Editor's pick"}
      </button>
    </div>

    <div class="section-label">Private admin notes</div>
    <textarea id="m-notes" style="min-height:80px;" placeholder="Internal notes...">${esc(item.adminNotes || "")}</textarea>

    <div style="margin-top:20px; display:flex; gap:10px; flex-wrap:wrap;">
      <button class="btn btn-black" id="m-cancel" style="flex:1;" type="button">Close</button>
      ${(isSuper || isDesk) ? `<button class="btn btn-red" id="m-delete" style="flex:1;" type="button">Delete</button>` : ""}
      <button class="btn" id="m-save-notes" style="flex:2;" type="button">Save notes</button>
    </div>
  `;

  openModalSafe(html);

  // --- Pipeline action handlers ---
  document.getElementById("m-start-review")?.addEventListener("click", async () => {
    try {
      await advanceToSectorReview(id, actorEmail);
      item.adminStatus = "sector_review";
      closeModalSafe();
      flash("Moved to sector review");
      renderAdminDashboard();
    } catch (err) {
      console.error(err);
      flash("Failed: " + (err.message || "error"));
    }
  });

  document.getElementById("m-forward-reg")?.addEventListener("click", async () => {
    const notes = prompt("Optional notes for the Regulatory Body:", item.sectorDeskNotes || "") || "";
    try {
      await forwardToRegulatory(id, actorEmail, notes);
      item.adminStatus = "regulatory_review";
      closeModalSafe();
      flash("Forwarded to Regulatory Body");
      renderAdminDashboard();
    } catch (err) {
      console.error(err);
      flash("Failed: " + (err.message || "error"));
    }
  });

  document.getElementById("m-protect")?.addEventListener("click", async () => {
    if (!confirm("Confirm ownership and issue protection certificate to the researcher?")) return;
    const org = actor?.organisation || actor?.profile?.organisation || "Regulatory Body";
    try {
      await markProtected(id, actorEmail, org);
      item.adminStatus = "protected";
      closeModalSafe();
      flash("Protected — researcher notified & certificate issued");
      renderAdminDashboard();
    } catch (err) {
      console.error(err);
      flash("Failed: " + (err.message || "error"));
    }
  });

  document.getElementById("m-publish")?.addEventListener("click", async () => {
    if (!confirm("Publish this protected research for public / approved investors?")) return;
    try {
      await publishInnovation(id, actorEmail);
      item.adminStatus = "published";
      item.visibility = "public";
      closeModalSafe();
      flash("Published — now visible publicly");
      renderAdminDashboard();
    } catch (err) {
      console.error(err);
      flash("Failed: " + (err.message || "error"));
    }
  });

  // --- Feature / editor pick ---
  document.getElementById("m-toggle-featured")?.addEventListener("click", async () => {
    const newVal = !item.featured;
    try {
      await setFeatured(id, newVal);
      item.featured = newVal;
      const btn = document.getElementById("m-toggle-featured");
      btn.className = `btn btn-sm ${newVal ? "btn-black" : "btn-outline"}`;
      btn.textContent = newVal ? "Featured" : "Feature";
      flash(newVal ? "Featured" : "Unfeatured");
    } catch (err) {
      console.error(err);
      flash("Update failed");
    }
  });

  document.getElementById("m-toggle-editor")?.addEventListener("click", async () => {
    const newVal = !item.editorPick;
    try {
      await setEditorPick(id, newVal);
      item.editorPick = newVal;
      const btn = document.getElementById("m-toggle-editor");
      btn.className = `btn btn-sm ${newVal ? "btn-black" : "btn-outline"}`;
      btn.textContent = newVal ? "Editor's pick" : "Mark Editor's pick";
      flash(newVal ? "Marked as Editor's pick" : "Removed");
    } catch (err) {
      console.error(err);
      flash("Update failed");
    }
  });

  document.getElementById("m-cancel")?.addEventListener("click", closeModalSafe);

  document.getElementById("m-delete")?.addEventListener("click", async () => {
    if (!confirm("Delete this submission permanently?")) return;
    try {
      await deleteInnovation(id);
      closeModalSafe();
      flash("Deleted");
      renderAdminDashboard();
    } catch (err) {
      console.error(err);
      flash("Delete failed");
    }
  });

  document.getElementById("m-save-notes")?.addEventListener("click", async () => {
    try {
      await setAdminNotes(id, document.getElementById("m-notes").value);
      item.adminNotes = document.getElementById("m-notes").value;
      closeModalSafe();
      flash("Notes saved");
    } catch (err) {
      console.error(err);
      flash("Save failed");
    }
  });
}

function exportSubmissionsCSV() {
  const list = adminState.currentInnovations;
  if (!list.length) { alert("Nothing to export."); return; }
  const rows = [["ID","Title","Author","Email","University","Sector","TRL","Status","Featured","EditorPick","VerificationCode"]];
  list.forEach(i => {
    rows.push([
      i.id,
      csvSafe(i.title), csvSafe(i.author), csvSafe(i.email),
      csvSafe(i.university), csvSafe(i.sector),
      i.trl || "",
      i.adminStatus || "submitted",
      i.featured ? "yes" : "no",
      i.editorPick ? "yes" : "no",
      i.verificationCode || ""
    ]);
  });
  downloadCSV(rows, "scipool-submissions.csv");
}

function csvSafe(v) {
  return '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
}
function downloadCSV(rows, filename) {
  const csv = rows.map(r => r.join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

/* ============================================================
   TAB 2: RESEARCHERS
   ============================================================ */

async function renderResearchersTab(el) {
  el.innerHTML = `<div style="padding:40px; text-align:center; color:var(--ink-faint);">Loading researchers…</div>`;
  try {
    adminState.cachedUsers = await listAllUsersWithStats();
  } catch (e) {
    el.innerHTML = `<div class="alert alert-warn">Could not load users: ${esc(e.message)}</div>`;
    return;
  }

  const users = adminState.cachedUsers;
  const stats = {
    total: users.length,
    verified: users.filter(u => u.verified).length,
    featured: users.filter(u => u.featured).length,
    suspended: users.filter(u => u.suspended).length
  };

  el.innerHTML = `
    <div class="dash-kpis" style="margin-bottom:18px;">
      <div class="dash-kpi"><div class="k-lbl">Registered</div><div class="k-val">${stats.total}</div></div>
      <div class="dash-kpi black"><div class="k-lbl">Verified</div><div class="k-val">${stats.verified}</div></div>
      <div class="dash-kpi red"><div class="k-lbl">Featured</div><div class="k-val">${stats.featured}</div></div>
      <div class="dash-kpi"><div class="k-lbl">Suspended</div><div class="k-val">${stats.suspended}</div></div>
    </div>

    <div class="browse-toolbar" style="margin-bottom:16px;">
      <div class="search-big">
        <input type="text" id="admin-user-search" placeholder="Search by name, email, university, role" value="${esc(adminState.researchersQuery)}" />
      </div>
      <select id="admin-user-filter">
        ${["all","verified","featured","unverified","suspended"].map(f =>
          `<option value="${f}" ${adminState.researchersFilter === f ? "selected" : ""}>${labelForUserFilter(f)}</option>`
        ).join("")}
      </select>
      <button class="btn btn-sm btn-outline" id="admin-export-users" type="button">Export CSV</button>
    </div>

    <div class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Email</th>
            <th>Role</th>
            <th>University / Org</th>
            <th>Submissions</th>
            <th>Status</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody id="admin-user-tbody"></tbody>
      </table>
    </div>
  `;

  document.getElementById("admin-user-search").addEventListener("input", e => {
    adminState.researchersQuery = e.target.value;
    paintResearcherRows();
  });
  document.getElementById("admin-user-filter").addEventListener("change", e => {
    adminState.researchersFilter = e.target.value;
    paintResearcherRows();
  });
  document.getElementById("admin-export-users").addEventListener("click", exportResearchersCSV);

  paintResearcherRows();
}

function labelForUserFilter(f) {
  return {
    all: "All researchers",
    verified: "Verified only",
    featured: "Featured only",
    unverified: "Unverified",
    suspended: "Suspended"
  }[f] || f;
}

function paintResearcherRows() {
  const tbody = document.getElementById("admin-user-tbody");
  if (!tbody || !adminState.cachedUsers) return;

  let list = adminState.cachedUsers.slice();

  const q = adminState.researchersQuery.toLowerCase().trim();
  if (q) {
    list = list.filter(u =>
      ((u.name || "") + " " + (u.email || "") + " " + (u.role || "") + " " +
       (u.profile?.university || u.profile?.chapterUniversity || u.profile?.organisation || u.profile?.ministry || ""))
        .toLowerCase().includes(q)
    );
  }
  const f = adminState.researchersFilter;
  if (f === "verified") list = list.filter(u => u.verified);
  else if (f === "featured") list = list.filter(u => u.featured);
  else if (f === "unverified") list = list.filter(u => !u.verified);
  else if (f === "suspended") list = list.filter(u => u.suspended);

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:24px; color:var(--ink-faint);">No researchers match.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(u => {
    const org = u.profile?.university || u.profile?.chapterUniversity || u.profile?.organisation || u.profile?.ministry || "—";
    return `
      <tr data-uid="${u.uid}">
        <td>
          <strong style="color:var(--ink);">${esc(u.name || "")}</strong>
          ${u.featured ? '<span class="pill published" style="margin-left:6px; font-size:9px;"></span>' : ""}
        </td>
        <td style="font-size:12px;">${esc(u.email || "")}</td>
        <td>${esc(u.role || "")}</td>
        <td style="font-size:12px;">${esc(org)}</td>
        <td>${u.submissionCount || 0}</td>
        <td>${userStatusPill(u)}</td>
        <td style="white-space:nowrap;">
          <button class="btn-tiny black" data-act="manage" data-uid="${u.uid}" type="button">Manage</button>
        </td>
      </tr>
    `;
  }).join("");

  tbody.querySelectorAll("[data-act]").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.dataset.act === "manage") openManageUserModal(btn.dataset.uid);
    });
  });
}

function userStatusPill(u) {
  if (u.suspended) return `<span class="pill" style="background:#FFE5E9;color:#9B0A22;">Suspended</span>`;
  if (u.status === "pending" || u.accountStatus === "pending") {
    return `<span class="pill" style="background:#FFF4E5;color:#6b3d00;">Pending approval</span>`;
  }
  if (u.verified) return `<span class="pill" style="background:#E8F3E3;color:#1e3a0f;">Verified</span>`;
  return `<span class="pill" style="background:#FFF4E5;color:#6b3d00;">Unverified</span>`;
}

async function openManageUserModal(uid) {
  const user = adminState.cachedUsers.find(x => x.uid === uid);
  if (!user) {
    console.warn("Manage: user not found", uid);
    return;
  }

  const theirInnovations = adminState.currentInnovations.filter(i => i.email === user.email);

  const html = `
    <h3>Manage researcher</h3>
    <p style="color:var(--ink-soft); font-size:13px; margin-bottom:16px;">
      <strong>${esc(user.name || "")}</strong> · ${esc(user.email || "")} · ${esc(user.role || "")}
    </p>

    <div class="section-label">Account status</div>
    <div class="role-cards" style="grid-template-columns: repeat(2,1fr);">
      <div class="role-card ${user.verified ? "selected" : ""}" id="u-toggle-verified" style="text-align:center; cursor:pointer;">
        <div class="role-name">${user.verified ? "Verified" : "Verify account"}</div>
      </div>
      <div class="role-card ${user.featured ? "selected" : ""}" id="u-toggle-featured" style="text-align:center; cursor:pointer;">
        <div class="role-name">${user.featured ? "Featured" : "Feature researcher"}</div>
      </div>
    </div>

    <div class="section-label" style="margin-top:20px;">Submissions by this researcher (${theirInnovations.length})</div>
    <div style="max-height:220px; overflow-y:auto; border:1px solid var(--line); border-radius:8px; padding:8px; background:var(--cream);">
      ${theirInnovations.length
        ? theirInnovations.map(i => `
            <div style="padding:10px 8px; border-bottom:1px solid var(--line); display:flex; justify-content:space-between; gap:8px; align-items:center;">
              <div style="flex:1; min-width:0;">
                <div style="font-size:13px; font-weight:700;">${esc(i.title)}</div>
                <div style="font-size:11px; color:var(--ink-faint);">TRL ${i.trl || "?"} · ${esc(i.sector || "")}</div>
              </div>
              <button class="btn-tiny outline" data-view="${i.id}" type="button" style="flex-shrink:0;">View</button>
            </div>`).join("")
        : '<p style="padding:10px; font-size:12px; color:var(--ink-faint);">No submissions yet.</p>'
      }
    </div>

    <div class="section-label" style="margin-top:20px;">Private admin notes</div>
    <textarea id="u-notes" style="min-height:80px;" placeholder="Internal notes...">${esc(user.adminNotes || "")}</textarea>

    <div class="section-label" style="margin-top:20px; color:var(--flag-red);">Danger zone</div>
    <div style="display:flex; flex-direction:column; gap:10px;">
      <button class="btn btn-red" id="u-delete-research" type="button" ${theirInnovations.length === 0 ? "disabled style='opacity:0.5;'" : ""}>
        Delete all research by this researcher (${theirInnovations.length})
      </button>
      <button class="btn ${user.suspended ? "btn-black" : "btn-red"}" id="u-suspend" type="button">
        ${user.suspended ? "Unsuspend account" : "Suspend account"}
      </button>
    </div>

    <div style="margin-top:20px; display:flex; gap:10px; flex-wrap:wrap;">
      <button class="btn btn-black" id="u-cancel" style="flex:1;" type="button">Close</button>
      <button class="btn" id="u-save" style="flex:2;" type="button">Save notes</button>
    </div>
  `;

  openModalSafe(html);

  document.getElementById("u-toggle-verified")?.addEventListener("click", async () => {
    try {
      await verifyUser(uid, !user.verified);
      user.verified = !user.verified;
      const el = document.getElementById("u-toggle-verified");
      el.classList.toggle("selected", user.verified);
      el.querySelector(".role-name").textContent = user.verified ? "Verified" : "Verify account";
      paintResearcherRows();
      flash("Updated");
    } catch (err) {
      console.error(err);
      flash("Update failed");
    }
  });

  document.getElementById("u-toggle-featured")?.addEventListener("click", async () => {
    try {
      await featureUser(uid, !user.featured);
      user.featured = !user.featured;
      const el = document.getElementById("u-toggle-featured");
      el.classList.toggle("selected", user.featured);
      el.querySelector(".role-name").textContent = user.featured ? "Featured" : "Feature researcher";
      paintResearcherRows();
      flash("Updated");
    } catch (err) {
      console.error(err);
      flash("Update failed");
    }
  });

  document.getElementById("u-suspend")?.addEventListener("click", async () => {
    const isSuspending = !user.suspended;
    const msg = isSuspending
      ? "Suspend this researcher? They will not be able to sign in."
      : "Unsuspend this researcher? They will be able to sign in again.";
    if (!confirm(msg)) return;

    try {
      await suspendUser(uid, isSuspending);
      user.suspended = isSuspending;
      const btn = document.getElementById("u-suspend");
      btn.className = `btn ${isSuspending ? "btn-black" : "btn-red"}`;
      btn.textContent = isSuspending ? "Unsuspend account" : "Suspend account";
      paintResearcherRows();
      flash(isSuspending ? "Account suspended" : "Account reactivated");
    } catch (err) {
      console.error(err);
      flash("Update failed");
    }
  });

  document.getElementById("u-delete-research")?.addEventListener("click", async () => {
    if (!theirInnovations.length) return;
    const confirmMsg = `Permanently delete ALL ${theirInnovations.length} submission(s) by ${user.name}?\n\nThis cannot be undone. Any certificates issued for these submissions will no longer verify.`;
    if (!confirm(confirmMsg)) return;
    if (!confirm("Are you absolutely sure? This is irreversible.")) return;

    try {
      const batch = writeBatch(db);
      theirInnovations.forEach(i => {
        batch.delete(doc(db, "innovations", i.id));
      });
      await batch.commit();

      adminState.currentInnovations = adminState.currentInnovations.filter(
        i => i.email !== user.email
      );
      flash(`Deleted ${theirInnovations.length} submission(s)`);
      closeModalSafe();
      renderAdminDashboard();
    } catch (err) {
      console.error(err);
      flash("Delete failed: " + err.message);
    }
  });

  document.getElementById("u-cancel")?.addEventListener("click", closeModalSafe);
  document.getElementById("u-save")?.addEventListener("click", async () => {
    try {
      await setUserAdminNotes(uid, document.getElementById("u-notes").value);
      closeModalSafe();
      flash("Notes saved");
    } catch (err) {
      console.error(err);
      flash("Save failed");
    }
  });

  document.querySelectorAll("#modal-content [data-view]").forEach(btn => {
    btn.addEventListener("click", () => {
      closeModalSafe();
      setTimeout(() => {
        if (typeof window.openDrawer === "function") window.openDrawer(btn.dataset.view);
      }, 150);
    });
  });
}

function exportResearchersCSV() {
  const list = adminState.cachedUsers || [];
  if (!list.length) { alert("Nothing to export."); return; }
  const rows = [["Name","Email","Role","Org","Submissions","AvgTRL","Verified","Featured","Suspended"]];
  list.forEach(u => {
    const org = u.profile?.university || u.profile?.chapterUniversity || u.profile?.organisation || u.profile?.ministry || "";
    rows.push([
      csvSafe(u.name), csvSafe(u.email), csvSafe(u.role), csvSafe(org),
      u.submissionCount || 0, u.avgTrl || "",
      u.verified ? "yes" : "no", u.featured ? "yes" : "no", u.suspended ? "yes" : "no"
    ]);
  });
  downloadCSV(rows, "scipool-researchers.csv");
}

/* ============================================================
   TAB 3: FEATURED
   ============================================================ */

function renderFeaturedTab(el) {
  const all = adminState.currentInnovations;
  const featuredItems = all.filter(i => i.featured);
  const editorPicks = all.filter(i => i.editorPick);
  const featuredUsers = (adminState.cachedUsers || []).filter(u => u.featured);

  el.innerHTML = `
    <div class="alert alert-info">
      Featured items appear at the top of the homepage. Editor's picks get a special badge. Featured researchers appear in the "Featured Innovators" strip on the homepage.
    </div>

    <div class="section-header-row" style="margin-top:20px;">
      <h3 class="section-title">Featured innovations (${featuredItems.length})</h3>
    </div>
    ${renderFeaturedItemsList(featuredItems, "innovation")}

    <div class="section-header-row" style="margin-top:30px;">
      <h3 class="section-title">Editor's picks (${editorPicks.length})</h3>
    </div>
    ${renderFeaturedItemsList(editorPicks, "editor")}

    <div class="section-header-row" style="margin-top:30px;">
      <h3 class="section-title">👤 Featured researchers (${featuredUsers.length})</h3>
    </div>
    ${renderFeaturedUsersList(featuredUsers)}
  `;

  el.querySelectorAll("[data-unfeature]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.unfeature;
      try {
        await setFeatured(id, false);
        const item = adminState.currentInnovations.find(x => x.id === id);
        if (item) item.featured = false;
        renderAdminDashboard();
        flash("Unfeatured");
      } catch (err) {
        console.error(err);
        flash("Update failed");
      }
    });
  });
  el.querySelectorAll("[data-uneditor]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.uneditor;
      try {
        await setEditorPick(id, false);
        const item = adminState.currentInnovations.find(x => x.id === id);
        if (item) item.editorPick = false;
        renderAdminDashboard();
        flash("Removed");
      } catch (err) {
        console.error(err);
        flash("Update failed");
      }
    });
  });
  el.querySelectorAll("[data-unfeature-user]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const uid = btn.dataset.unfeatureUser;
      try {
        await featureUser(uid, false);
        const u = adminState.cachedUsers?.find(x => x.uid === uid);
        if (u) u.featured = false;
        renderAdminDashboard();
        flash("Unfeatured");
      } catch (err) {
        console.error(err);
        flash("Update failed");
      }
    });
  });
}

function renderFeaturedItemsList(items, kind) {
  if (!items.length) {
    return `<p style="color:var(--ink-faint); font-size:13px; padding:12px 0;">Nothing ${kind === "editor" ? "marked as editor's pick" : "featured"} yet.</p>`;
  }
  return `
    <div class="feed-list">
      ${items.map(i => `
        <div class="inn-card" style="border-left-color: var(--gold);">
          <div class="inn-card-body">
            <div style="display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; align-items:flex-start;">
              <div style="flex:1; min-width:0;">
                <h4 style="margin-bottom:6px; font-size:15px;">${esc(i.title)}</h4>
                <div style="font-size:12px; color:var(--ink-soft);">${esc(i.author)} · ${esc(i.university)}</div>
              </div>
              <button class="btn-tiny btn-red" ${kind === "editor" ? `data-uneditor="${i.id}"` : `data-unfeature="${i.id}"`} type="button">Remove</button>
            </div>
          </div>
        </div>
      `).join("")}
    </div>
  `;
}

function renderFeaturedUsersList(users) {
  if (!users.length) {
    return `<p style="color:var(--ink-faint); font-size:13px; padding:12px 0;">No featured researchers yet.</p>`;
  }
  return `
    <div class="feed-list">
      ${users.map(u => `
        <div class="inn-card" style="border-left-color: var(--flag-red);">
          <div class="inn-card-body">
            <div style="display:flex; justify-content:space-between; gap:12px; flex-wrap:wrap; align-items:flex-start;">
              <div style="flex:1; min-width:0;">
                <h4 style="margin-bottom:6px; font-size:15px;">${esc(u.name)}</h4>
                <div style="font-size:12px; color:var(--ink-soft);">${esc(u.email)} · ${esc(u.role)}</div>
              </div>
              <button class="btn-tiny btn-red" data-unfeature-user="${u.uid}" type="button">Remove</button>
            </div>
          </div>
        </div>
      `).join("")}
    </div>
  `;
}

/* ============================================================
   TAB 4: APPROVALS (Investor / Government pending accounts)
   Super Admin only — approve or reject access requests.
   ============================================================ */

async function renderApprovalsTab(el) {
  el.innerHTML = `<div style="padding:40px; text-align:center; color:var(--ink-faint);">Loading pending accounts…</div>`;

  try {
    if (!adminState.cachedUsers) {
      adminState.cachedUsers = await listAllUsersWithStats();
    }
  } catch (e) {
    el.innerHTML = `<div class="alert alert-warn">Could not load users: ${esc(e.message)}</div>`;
    return;
  }

  const pendingRoles = ["Industry / Investor", "Government / Policy", "investor", "government"];
  const pending = (adminState.cachedUsers || []).filter(u => {
    const role = u.role || "";
    const status = (u.status || u.accountStatus || "").toLowerCase();
    const needsApproval = pendingRoles.includes(role);
    return needsApproval && (status === "pending" || status === "" || (!u.verified && needsApproval));
  });

  const approvedInvestors = (adminState.cachedUsers || []).filter(u =>
    (u.role === "Industry / Investor" || u.role === "investor") &&
    (u.verified || u.status === "approved" || u.accountStatus === "approved")
  );
  const approvedGov = (adminState.cachedUsers || []).filter(u =>
    (u.role === "Government / Policy" || u.role === "government") &&
    (u.verified || u.status === "approved" || u.accountStatus === "approved")
  );

  el.innerHTML = `
    <div class="alert alert-info">
      <strong>Super Admin control.</strong> Investor and Government accounts must be approved before they can browse the full pool or post challenges. Young Scientists and University Chapters do not need approval.
    </div>

    <div class="dash-kpis" style="margin-bottom:18px;">
      <div class="dash-kpi red"><div class="k-lbl">Pending approval</div><div class="k-val">${pending.length}</div></div>
      <div class="dash-kpi"><div class="k-lbl">Approved investors</div><div class="k-val">${approvedInvestors.length}</div></div>
      <div class="dash-kpi black"><div class="k-lbl">Approved government</div><div class="k-val">${approvedGov.length}</div></div>
    </div>

    <div class="section-header-row" style="margin-top:12px;">
      <h3 class="section-title">Pending requests (${pending.length})</h3>
    </div>

    ${pending.length === 0
      ? `<p style="color:var(--ink-faint); font-size:13px; padding:12px 0;">No pending Investor or Government accounts.</p>`
      : `<div class="table-scroll"><table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Organisation</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${pending.map(u => {
              const org = u.profile?.organisation || u.profile?.ministry || u.profile?.orgType || "—";
              return `
                <tr data-uid="${u.uid}">
                  <td><strong>${esc(u.name || "")}</strong></td>
                  <td style="font-size:12px;">${esc(u.email || "")}</td>
                  <td>${esc(u.role || "")}</td>
                  <td style="font-size:12px;">${esc(org)}</td>
                  <td style="white-space:nowrap;">
                    <button class="btn-tiny yellow" data-approve="${u.uid}" type="button">Approve</button>
                    <button class="btn-tiny red" data-reject="${u.uid}" type="button">Reject</button>
                  </td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table></div>`
    }
  `;

  el.querySelectorAll("[data-approve]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const uid = btn.dataset.approve;
      try {
        await verifyUser(uid, true);
        // Also mark account status if the field exists in your data layer
        try {
          await updateDoc(doc(db, "users", uid), {
            status: "approved",
            accountStatus: "approved",
            verified: true,
            approvedAt: serverTimestamp()
          });
        } catch (_) { /* field may not exist yet */ }
        const u = adminState.cachedUsers.find(x => x.uid === uid);
        if (u) {
          u.verified = true;
          u.status = "approved";
          u.accountStatus = "approved";
        }
        flash("Account approved");
        renderApprovalsTab(el);
      } catch (err) {
        console.error(err);
        flash("Approve failed");
      }
    });
  });

  el.querySelectorAll("[data-reject]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const uid = btn.dataset.reject;
      if (!confirm("Reject this account request? They will not get full access.")) return;
      try {
        await verifyUser(uid, false);
        try {
          await updateDoc(doc(db, "users", uid), {
            status: "rejected",
            accountStatus: "rejected",
            verified: false,
            rejectedAt: serverTimestamp()
          });
        } catch (_) {}
        const u = adminState.cachedUsers.find(x => x.uid === uid);
        if (u) {
          u.verified = false;
          u.status = "rejected";
          u.accountStatus = "rejected";
        }
        flash("Account rejected");
        renderApprovalsTab(el);
      } catch (err) {
        console.error(err);
        flash("Reject failed");
      }
    });
  });
}

/* ============================================================
   TAB 5: SECTOR DESKS & REGULATORS
   Only Super Admin creates these accounts.
   ============================================================ */

function getSecondaryAuth() {
  // Create users without switching the Super Admin session
  const main = getApp();
  let secondary = getApps().find(a => a.name === "Secondary");
  if (!secondary) {
    secondary = initializeApp(main.options, "Secondary");
  }
  return getAuth(secondary);
}

async function createStaffAccount({ email, password, name, role, sector, organisation }) {
  const secondaryAuth = getSecondaryAuth();
  const cred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
  const uid = cred.user.uid;

  const payload = {
    uid,
    name,
    email: email.toLowerCase().trim(),
    role, // "sector_desk" | "regulatory"
    sector: sector || null,
    organisation: organisation || "",
    profile: {
      sector: sector || null,
      organisation: organisation || "",
      createdBySuperAdmin: true
    },
    status: "approved",
    accountStatus: "approved",
    verified: true,
    staff: true,
    joinedAt: serverTimestamp()
  };

  await setDoc(doc(db, "users", uid), payload);

  try {
    await secondarySignOut(secondaryAuth);
  } catch (_) {}

  return payload;
}

async function renderDesksTab(el) {
  el.innerHTML = `<div style="padding:40px; text-align:center; color:var(--ink-faint);">Loading desk accounts…</div>`;

  try {
    if (!adminState.cachedUsers) {
      adminState.cachedUsers = await listAllUsersWithStats();
    }
  } catch (e) {
    el.innerHTML = `<div class="alert alert-warn">Could not load users: ${esc(e.message)}</div>`;
    return;
  }

  const desks = (adminState.cachedUsers || []).filter(u =>
    u.role === "sector_desk" || u.role === "Sector Desk"
  );
  const regulators = (adminState.cachedUsers || []).filter(u =>
    u.role === "regulatory" || u.role === "Regulatory Body" || u.role === "regulator"
  );

  const coveredSectors = new Set(desks.map(d => d.sector || d.profile?.sector).filter(Boolean));
  const missingSectors = SECTOR_DESKS.filter(s => !coveredSectors.has(s));

  el.innerHTML = `
    <div class="alert alert-info">
      <strong>Government-controlled staffing.</strong> Only the Super Admin can create Sector Desk and Regulatory accounts.
      Each of the 12 sectors should have one desk. Research is routed only to the matching sector desk, then to regulators for ownership protection, then back to the desk for public publishing.
    </div>

    <div class="dash-kpis" style="margin-bottom:18px;">
      <div class="dash-kpi"><div class="k-lbl">Sector desks</div><div class="k-val">${desks.length} / 12</div></div>
      <div class="dash-kpi black"><div class="k-lbl">Regulators</div><div class="k-val">${regulators.length}</div></div>
      <div class="dash-kpi red"><div class="k-lbl">Sectors without desk</div><div class="k-val">${missingSectors.length}</div></div>
    </div>

    <div style="display:flex; gap:12px; flex-wrap:wrap; margin-bottom:22px;">
      <button class="btn btn-red" id="btn-create-desk" type="button">+ Create Sector Desk account</button>
      <button class="btn btn-black" id="btn-create-regulator" type="button">+ Create Regulatory account</button>
    </div>

    <div class="section-header-row">
      <h3 class="section-title">Sector desk accounts</h3>
    </div>
    ${desks.length === 0
      ? `<p style="color:var(--ink-faint); font-size:13px;">No sector desk accounts yet. Create one for each of the 12 sectors.</p>`
      : `<div class="table-scroll"><table>
          <thead><tr><th>Name</th><th>Email</th><th>Sector</th><th>Status</th></tr></thead>
          <tbody>
            ${desks.map(u => `
              <tr>
                <td><strong>${esc(u.name || "")}</strong></td>
                <td style="font-size:12px;">${esc(u.email || "")}</td>
                <td>${esc(u.sector || u.profile?.sector || "—")}</td>
                <td><span class="pill" style="background:#E8F3E3;color:#1e3a0f;">Active</span></td>
              </tr>
            `).join("")}
          </tbody>
        </table></div>`
    }

    ${missingSectors.length ? `
      <p style="margin-top:12px; font-size:13px; color:var(--ink-soft);">
        <strong>Missing desks:</strong> ${missingSectors.map(s => esc(s)).join(" · ")}
      </p>
    ` : ""}

    <div class="section-header-row" style="margin-top:28px;">
      <h3 class="section-title">Regulatory body accounts</h3>
    </div>
    ${regulators.length === 0
      ? `<p style="color:var(--ink-faint); font-size:13px;">No regulatory accounts yet.</p>`
      : `<div class="table-scroll"><table>
          <thead><tr><th>Name</th><th>Email</th><th>Organisation</th><th>Status</th></tr></thead>
          <tbody>
            ${regulators.map(u => `
              <tr>
                <td><strong>${esc(u.name || "")}</strong></td>
                <td style="font-size:12px;">${esc(u.email || "")}</td>
                <td>${esc(u.organisation || u.profile?.organisation || "—")}</td>
                <td><span class="pill" style="background:#E8F3E3;color:#1e3a0f;">Active</span></td>
              </tr>
            `).join("")}
          </tbody>
        </table></div>`
    }

    <div class="section-header-row" style="margin-top:28px;">
      <h3 class="section-title">Research pipeline (reminder)</h3>
    </div>
    <ol style="font-size:13px; line-height:1.7; color:var(--ink-soft); padding-left:18px;">
      <li><strong>Submitted</strong> — researcher uploads; SHA-256 issued immediately. Visible only to the matching Sector Desk (Super Admin can view, cannot publish).</li>
      <li><strong>Sector review</strong> — desk officers validate quality and relevance.</li>
      <li><strong>Regulatory review</strong> — desk forwards to Regulatory Body for legal ownership confirmation.</li>
      <li><strong>Protected</strong> — regulator issues ownership certificate; researcher is notified and can download it.</li>
      <li><strong>Published</strong> — Sector Desk returns the protected research to public view. Only then can approved Investors / Government see and select it.</li>
    </ol>
  `;

  document.getElementById("btn-create-desk")?.addEventListener("click", () => openCreateStaffModal("sector_desk"));
  document.getElementById("btn-create-regulator")?.addEventListener("click", () => openCreateStaffModal("regulatory"));
}

function openCreateStaffModal(kind) {
  const isDesk = kind === "sector_desk";
  const title = isDesk ? "Create Sector Desk account" : "Create Regulatory Body account";

  const sectorOptions = SECTOR_DESKS.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join("");

  openModalSafe(`
    <h3>${title}</h3>
    <div class="alert alert-info" style="margin-bottom:14px;">
      ${isDesk
        ? "This account will only receive research for its assigned sector."
        : "This account reviews ownership and issues protection certificates."}
      The officer can change their password after first login.
    </div>
    <form id="create-staff-form">
      <div class="form-row">
        <label>Full name <span class="req">*</span></label>
        <input type="text" id="staff-name" required placeholder="e.g. Dr. Amina Nambi" />
      </div>
      <div class="form-row">
        <label>Work email <span class="req">*</span></label>
        <input type="email" id="staff-email" required placeholder="e.g. health.desk@gov.ug" />
      </div>
      <div class="form-row">
        <label>Temporary password <span class="req">*</span></label>
        <input type="text" id="staff-password" required minlength="6" placeholder="Min 6 characters — share securely" />
      </div>
      ${isDesk ? `
        <div class="form-row">
          <label>Sector desk <span class="req">*</span></label>
          <select id="staff-sector" required>
            <option value="">Select sector</option>
            ${sectorOptions}
          </select>
        </div>
      ` : `
        <div class="form-row">
          <label>Organisation / body <span class="req">*</span></label>
          <input type="text" id="staff-org" required placeholder="e.g. Uganda Registration Services Bureau" />
        </div>
      `}
      <div style="display:flex; gap:10px; margin-top:12px;">
        <button type="button" class="btn btn-black" id="staff-cancel" style="flex:1;">Cancel</button>
        <button type="submit" class="btn btn-red" style="flex:2;">Create account</button>
      </div>
    </form>
  `);

  document.getElementById("staff-cancel")?.addEventListener("click", closeModalSafe);

  document.getElementById("create-staff-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("staff-name").value.trim();
    const email = document.getElementById("staff-email").value.trim().toLowerCase();
    const password = document.getElementById("staff-password").value;
    const sector = isDesk ? document.getElementById("staff-sector").value : null;
    const organisation = isDesk ? "" : document.getElementById("staff-org").value.trim();

    if (!name || !email || !password || password.length < 6) {
      flash("Fill all required fields (password min 6 chars)");
      return;
    }
    if (isDesk && !sector) {
      flash("Select a sector");
      return;
    }

    const submitBtn = e.target.querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Creating…";
    }

    try {
      await createStaffAccount({
        email,
        password,
        name,
        role: isDesk ? "sector_desk" : "regulatory",
        sector,
        organisation
      });
      // refresh cache
      try {
        adminState.cachedUsers = await listAllUsersWithStats();
      } catch (_) {
        adminState.cachedUsers = (adminState.cachedUsers || []).concat([{
          name, email, role: isDesk ? "sector_desk" : "regulatory", sector, organisation, verified: true
        }]);
      }
      closeModalSafe();
      flash(isDesk ? "Sector desk account created" : "Regulatory account created");
      // re-render desks tab
      const content = document.getElementById("admin-tab-content");
      if (content && adminState.tab === "desks") renderDesksTab(content);
    } catch (err) {
      console.error(err);
      flash(err.message || "Create failed");
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Create account";
      }
    }
  });
}

console.log("SciPool: admin.js loaded (Super Admin = admin@gmail.com + Sector desks)");
