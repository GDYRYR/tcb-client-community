const express = require("express");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const { db, uid, now } = require("../db");
const { signToken, authRequired, adminRequired, optionalAuth } = require("../middleware/auth");

const router = express.Router();

const MAX = parseInt(process.env.MAX_UPLOAD_BYTES || "8388608", 10);
const uploadDir = path.join(__dirname, "..", "..", "data", "uploads");
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const safe = Date.now() + "-" + (file.originalname || "file").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    cb(null, safe);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: MAX },
  fileFilter: (_req, file, cb) => {
    const ok = /\.(pdf|png|jpe?g|gif|webp|doc|docx|xls|xlsx|txt|csv)$/i.test(file.originalname || "");
    cb(ok ? null : new Error("File type not allowed"), ok);
  }
});

const PUBLIC_STATUSES = new Set(["documents_approved", "completed"]);
const STATUS_LABEL = {
  pending_review: "Pending Review",
  under_review: "Under Review",
  documents_approved: "Documents Approved",
  additional_info_required: "Additional Information Required",
  completed: "Completed",
  rejected: "Rejected"
};

function log(action, entity_type, entity_id, details, admin) {
  db.prepare(
    `INSERT INTO activity (id, action, entity_type, entity_id, details, admin, at) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(uid(), action, entity_type || "", entity_id || "", details || "", admin || "", now());
}

// ---------- Auth ----------
router.post("/auth/register", (req, res) => {
  const { full_name, email, password, country, country_code } = req.body || {};
  if (!full_name || !email || !password) return res.status(400).json({ error: "Name, email and password required" });
  if (String(password).length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
  const em = String(email).trim().toLowerCase();
  const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(em);
  if (exists) return res.status(409).json({ error: "An account with this email already exists" });

  const id = uid();
  const t = now();
  const hash = bcrypt.hashSync(password, 12);
  db.prepare(
    `INSERT INTO users (id, full_name, email, password_hash, country, country_code, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'client', ?, ?)`
  ).run(id, full_name.trim(), em, hash, country || "", country_code || "", t, t);

  // Link / create client profile
  let client = db.prepare("SELECT * FROM clients WHERE email = ? AND deleted = 0").get(em);
  if (!client) {
    const cid = uid();
    db.prepare(
      `INSERT INTO clients (id, full_name, email, country, country_code, status, notes, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, 'active', '', ?, ?, 0)`
    ).run(cid, full_name.trim(), em, country || "", country_code || "", t, t);
  } else {
    db.prepare(`UPDATE clients SET full_name = ?, country = ?, country_code = ?, updated_at = ? WHERE id = ?`)
      .run(full_name.trim(), country || "", country_code || "", t, client.id);
  }

  log("register_user", "user", id, em, "");
  const user = db.prepare("SELECT id, full_name, email, country, country_code, role, created_at FROM users WHERE id = ?").get(id);
  const token = signToken(user);
  res.json({ user, token });
});

router.post("/auth/login", (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: "Email and password required" });
  const userRow = db.prepare("SELECT * FROM users WHERE email = ?").get(String(email).trim().toLowerCase());
  if (!userRow || !bcrypt.compareSync(password, userRow.password_hash)) {
    return res.status(401).json({ error: "Invalid email or password" });
  }
  const user = {
    id: userRow.id,
    full_name: userRow.full_name,
    email: userRow.email,
    country: userRow.country,
    country_code: userRow.country_code,
    role: userRow.role,
    created_at: userRow.created_at
  };
  log("login", user.role === "admin" ? "admin" : "user", user.id, user.email, user.email);
  const token = signToken(user);
  res.json({ user, token });
});

router.get("/auth/me", authRequired, (req, res) => {
  res.json({ user: req.user });
});

router.patch("/auth/account", authRequired, (req, res) => {
  const { full_name, country, country_code, current_password, new_password } = req.body || {};
  if (!full_name || !String(full_name).trim()) return res.status(400).json({ error: "Name is required" });
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!row) return res.status(404).json({ error: "User not found" });

  if (new_password) {
    if (!current_password || !bcrypt.compareSync(current_password, row.password_hash)) {
      return res.status(400).json({ error: "Current password is incorrect" });
    }
    if (String(new_password).length < 8) return res.status(400).json({ error: "New password must be at least 8 characters" });
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(bcrypt.hashSync(new_password, 12), row.id);
  }

  const t = now();
  db.prepare(`UPDATE users SET full_name = ?, country = ?, country_code = ?, updated_at = ? WHERE id = ?`)
    .run(full_name.trim(), country || "", country_code || "", t, row.id);

  const client = db.prepare("SELECT * FROM clients WHERE email = ? AND deleted = 0").get(row.email);
  if (client) {
    db.prepare(`UPDATE clients SET full_name = ?, country = ?, country_code = ?, updated_at = ? WHERE id = ?`)
      .run(full_name.trim(), country || "", country_code || "", t, client.id);
  }

  const user = db.prepare("SELECT id, full_name, email, country, country_code, role, created_at FROM users WHERE id = ?").get(row.id);
  res.json({ user });
});

// ---------- Public data ----------
router.get("/public/reviews", (req, res) => {
  const subs = db.prepare(
    `SELECT s.*, c.full_name AS client_name, c.country AS client_country, c.country_code AS client_country_code, c.id AS client_id
     FROM submissions s
     JOIN clients c ON c.id = s.client_id
     WHERE s.deleted = 0 AND c.deleted = 0 AND s.status IN ('documents_approved','completed') AND s.post_target = 'review'
     ORDER BY s.submitted_at DESC`
  ).all();

  const result = subs.map(s => {
    const docs = db.prepare(
      `SELECT id, name, type, title, data_url, stored_name FROM documents WHERE submission_id = ? AND deleted = 0`
    ).all(s.id);
    return {
      id: s.id,
      reference: s.reference,
      additional_info: s.additional_info,
      status: s.status,
      submitted_at: s.submitted_at,
      approved_at: s.approved_at,
      view_count: s.view_count,
      likes: s.likes,
      client: {
        id: s.client_id,
        full_name: s.client_name,
        country: s.client_country,
        country_code: s.client_country_code
      },
      documents: docs.map(d => ({
        id: d.id,
        name: d.name,
        type: d.type,
        title: d.title,
        dataUrl: d.data_url || (d.stored_name ? `/uploads/${d.stored_name}` : null)
      }))
    };
  });
  res.json({ reviews: result });
});

router.get("/public/news", (req, res) => {
  const subs = db.prepare(
    `SELECT s.*, c.full_name AS client_name, c.country AS client_country, c.country_code AS client_country_code, c.id AS client_id
     FROM submissions s
     JOIN clients c ON c.id = s.client_id
     WHERE s.deleted = 0 AND c.deleted = 0 AND s.status IN ('documents_approved','completed') AND s.post_target = 'news'
     ORDER BY s.submitted_at DESC`
  ).all();

  const result = subs.map(s => {
    const docs = db.prepare(
      `SELECT id, name, type, title, data_url, stored_name FROM documents WHERE submission_id = ? AND deleted = 0`
    ).all(s.id);
    return {
      id: s.id,
      reference: s.reference,
      additional_info: s.additional_info,
      status: s.status,
      submitted_at: s.submitted_at,
      approved_at: s.approved_at,
      view_count: s.view_count,
      likes: s.likes,
      client: {
        id: s.client_id,
        full_name: s.client_name,
        country: s.client_country,
        country_code: s.client_country_code
      },
      documents: docs.map(d => ({
        id: d.id,
        name: d.name,
        type: d.type,
        title: d.title,
        dataUrl: d.data_url || (d.stored_name ? `/uploads/${d.stored_name}` : null)
      }))
    };
  });
  res.json({ news: result });
});

router.get("/public/client/:id", (req, res) => {
  const c = db.prepare("SELECT * FROM clients WHERE id = ? AND deleted = 0").get(req.params.id);
  if (!c) return res.status(404).json({ error: "Client not found" });
  const reviews = db.prepare(
    `SELECT * FROM submissions WHERE client_id = ? AND deleted = 0 AND status IN ('documents_approved','completed') ORDER BY submitted_at DESC`
  ).all(c.id);
  const docs = db.prepare(
    `SELECT * FROM documents WHERE client_id = ? AND deleted = 0`
  ).all(c.id);
  res.json({
    client: {
      id: c.id,
      full_name: c.full_name,
      country: c.country,
      country_code: c.country_code,
      status: c.status,
      created_at: c.created_at,
      updated_at: c.updated_at
    },
    reviews: reviews.map(s => ({
      id: s.id,
      reference: s.reference,
      additional_info: s.additional_info,
      status: s.status,
      submitted_at: s.submitted_at,
      approved_at: s.approved_at,
      view_count: s.view_count,
      likes: s.likes,
      post_target: s.post_target
    })),
    documents: docs.filter(d => reviews.some(r => r.id === d.submission_id)).map(d => ({
      id: d.id,
      submission_id: d.submission_id,
      name: d.name,
      type: d.type,
      title: d.title,
      dataUrl: d.data_url || (d.stored_name ? `/uploads/${d.stored_name}` : null)
    }))
  });
});

// View count (once per session token provided by client)
router.post("/public/view/:submissionId", (req, res) => {
  const sessionId = (req.body && req.body.session_id) || req.headers["x-session-id"] || "";
  if (!sessionId) return res.status(400).json({ error: "session_id required" });
  const sub = db.prepare("SELECT * FROM submissions WHERE id = ? AND deleted = 0").get(req.params.submissionId);
  if (!sub) return res.status(404).json({ error: "Not found" });

  // Use reaction_sessions table loosely for views as well with a prefix
  const key = "view:" + sessionId;
  const seen = db.prepare("SELECT 1 FROM reaction_sessions WHERE submission_id = ? AND session_id = ?").get(sub.id, key);
  if (seen) return res.json({ view_count: sub.view_count, counted: false });

  db.prepare("INSERT INTO reaction_sessions (submission_id, session_id, reacted) VALUES (?, ?, 1)").run(sub.id, key);
  db.prepare("UPDATE submissions SET view_count = view_count + 1, updated_at = ? WHERE id = ?").run(now(), sub.id);
  const updated = db.prepare("SELECT view_count FROM submissions WHERE id = ?").get(sub.id);
  res.json({ view_count: updated.view_count, counted: true });
});

// Like toggle (once per session)
router.post("/public/like/:submissionId", (req, res) => {
  const sessionId = (req.body && req.body.session_id) || req.headers["x-session-id"] || "";
  if (!sessionId) return res.status(400).json({ error: "session_id required" });
  const sub = db.prepare("SELECT * FROM submissions WHERE id = ? AND deleted = 0").get(req.params.submissionId);
  if (!sub) return res.status(404).json({ error: "Not found" });

  const key = "like:" + sessionId;
  const existing = db.prepare("SELECT reacted FROM reaction_sessions WHERE submission_id = ? AND session_id = ?").get(sub.id, key);
  let likes = sub.likes;
  let active;
  if (existing && existing.reacted) {
    db.prepare("UPDATE reaction_sessions SET reacted = 0 WHERE submission_id = ? AND session_id = ?").run(sub.id, key);
    likes = Math.max(0, likes - 1);
    active = false;
  } else if (existing) {
    db.prepare("UPDATE reaction_sessions SET reacted = 1 WHERE submission_id = ? AND session_id = ?").run(sub.id, key);
    likes = likes + 1;
    active = true;
  } else {
    db.prepare("INSERT INTO reaction_sessions (submission_id, session_id, reacted) VALUES (?, ?, 1)").run(sub.id, key);
    likes = likes + 1;
    active = true;
  }
  db.prepare("UPDATE submissions SET likes = ?, updated_at = ? WHERE id = ?").run(likes, now(), sub.id);
  res.json({ likes, active });
});

// ---------- Client portal ----------
router.get("/me/dashboard", authRequired, (req, res) => {
  const client = db.prepare("SELECT * FROM clients WHERE email = ? AND deleted = 0").get(req.user.email);
  const subs = client
    ? db.prepare("SELECT * FROM submissions WHERE client_id = ? AND deleted = 0 ORDER BY submitted_at DESC").all(client.id)
    : [];
  const docs = client
    ? db.prepare("SELECT * FROM documents WHERE client_id = ? AND deleted = 0").all(client.id)
    : [];
  res.json({
    user: req.user,
    client: client ? { id: client.id, full_name: client.full_name, email: client.email, country: client.country, country_code: client.country_code } : null,
    stats: {
      submissions: subs.length,
      pending: subs.filter(s => s.status === "pending_review" || s.status === "under_review").length,
      approved: subs.filter(s => PUBLIC_STATUSES.has(s.status)).length,
      documents: docs.length
    },
    recent: subs.slice(0, 5)
  });
});

router.get("/me/submissions", authRequired, (req, res) => {
  const client = db.prepare("SELECT * FROM clients WHERE email = ? AND deleted = 0").get(req.user.email);
  if (!client) return res.json({ submissions: [] });
  const subs = db.prepare("SELECT * FROM submissions WHERE client_id = ? AND deleted = 0 ORDER BY submitted_at DESC").all(client.id);
  const out = subs.map(s => {
    const docs = db.prepare("SELECT id, name, size, type, slot FROM documents WHERE submission_id = ? AND deleted = 0").all(s.id);
    return { ...s, documents: docs };
  });
  res.json({ submissions: out });
});

router.post("/me/submit", authRequired, upload.array("files", 12), (req, res) => {
  const user = req.user;
  const additional_info = (req.body.additional_info || "").trim();
  const post_target = req.body.post_target === "news" ? "news" : "review";
  const country = req.body.country || user.country || "";
  const country_code = req.body.country_code || user.country_code || "";

  let client = db.prepare("SELECT * FROM clients WHERE email = ? AND deleted = 0").get(user.email);
  const t = now();
  if (!client) {
    const cid = uid();
    db.prepare(
      `INSERT INTO clients (id, full_name, email, country, country_code, status, notes, created_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, 'active', '', ?, ?, 0)`
    ).run(cid, user.full_name, user.email, country, country_code, t, t);
    client = db.prepare("SELECT * FROM clients WHERE id = ?").get(cid);
  } else {
    db.prepare(`UPDATE clients SET full_name = ?, country = ?, country_code = ?, updated_at = ? WHERE id = ?`)
      .run(user.full_name, country, country_code, t, client.id);
  }

  db.prepare(`UPDATE users SET country = ?, country_code = ?, updated_at = ? WHERE id = ?`)
    .run(country, country_code, t, user.id);

  const ref = "SYN-" + t.slice(0, 10).replace(/-/g, "") + "-" + Math.random().toString(36).slice(2, 8).toUpperCase();
  const sid = uid();
  db.prepare(
    `INSERT INTO submissions (id, reference, client_id, user_id, additional_info, status, post_target, admin_notes, submitted_at, approved_at, updated_at, view_count, likes, deleted)
     VALUES (?, ?, ?, ?, ?, 'pending_review', ?, '', ?, NULL, ?, 0, 0, 0)`
  ).run(sid, ref, client.id, user.id, additional_info, post_target, t, t);

  const files = req.files || [];
  files.forEach((f, i) => {
    const slot = Math.min(3, Math.floor(i / 4) + 1);
    db.prepare(
      `INSERT INTO documents (id, client_id, submission_id, slot, name, size, type, title, description, admin_notes, stored_name, data_url, uploaded_at, updated_at, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, NULL, ?, ?, 0)`
    ).run(uid(), client.id, sid, slot, f.originalname, f.size, f.mimetype || "", f.originalname, f.filename, t, t);
  });

  log("submission", "submission", sid, ref, user.email);
  res.json({ ok: true, reference: ref, submission_id: sid });
});

// ---------- Admin ----------
router.get("/admin/overview", adminRequired, (req, res) => {
  const clients = db.prepare("SELECT COUNT(*) AS n FROM clients WHERE deleted = 0").get().n;
  const subs = db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE deleted = 0").get().n;
  const pending = db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE deleted = 0 AND status = 'pending_review'").get().n;
  const files = db.prepare("SELECT COUNT(*) AS n FROM documents WHERE deleted = 0").get().n;
  const completed = db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE deleted = 0 AND status = 'completed'").get().n;
  const deleted = db.prepare("SELECT COUNT(*) AS n FROM clients WHERE deleted = 1").get().n
    + db.prepare("SELECT COUNT(*) AS n FROM documents WHERE deleted = 1").get().n;
  const activity = db.prepare("SELECT * FROM activity ORDER BY at DESC LIMIT 20").all();
  const recentSubs = db.prepare(
    `SELECT s.*, c.full_name AS client_name, c.email AS client_email FROM submissions s
     LEFT JOIN clients c ON c.id = s.client_id WHERE s.deleted = 0 ORDER BY s.submitted_at DESC LIMIT 10`
  ).all();
  res.json({ stats: { clients, subs, pending, files, completed, deleted }, activity, recentSubs });
});

router.get("/admin/clients", adminRequired, (req, res) => {
  const q = (req.query.q || "").toLowerCase();
  let rows = db.prepare("SELECT * FROM clients WHERE deleted = 0 ORDER BY created_at DESC").all();
  if (q) {
    rows = rows.filter(c =>
      (c.full_name || "").toLowerCase().includes(q) ||
      (c.email || "").toLowerCase().includes(q) ||
      (c.country || "").toLowerCase().includes(q)
    );
  }
  res.json({ clients: rows });
});

router.get("/admin/submissions", adminRequired, (req, res) => {
  const status = req.query.status || "";
  let sql = `SELECT s.*, c.full_name AS client_name, c.email AS client_email
             FROM submissions s LEFT JOIN clients c ON c.id = s.client_id
             WHERE s.deleted = 0`;
  const params = [];
  if (status) {
    sql += " AND s.status = ?";
    params.push(status);
  }
  sql += " ORDER BY s.submitted_at DESC";
  const rows = db.prepare(sql).all(...params);
  res.json({ submissions: rows });
});

router.get("/admin/submission/:id", adminRequired, (req, res) => {
  const s = db.prepare(
    `SELECT s.*, c.full_name AS client_name, c.email AS client_email, c.country AS client_country
     FROM submissions s LEFT JOIN clients c ON c.id = s.client_id WHERE s.id = ?`
  ).get(req.params.id);
  if (!s) return res.status(404).json({ error: "Not found" });
  const docs = db.prepare("SELECT * FROM documents WHERE submission_id = ? AND deleted = 0").all(s.id);
  res.json({
    submission: s,
    documents: docs.map(d => ({
      ...d,
      dataUrl: d.data_url || (d.stored_name ? `/uploads/${d.stored_name}` : null)
    }))
  });
});

router.patch("/admin/submission/:id", adminRequired, (req, res) => {
  const s = db.prepare("SELECT * FROM submissions WHERE id = ?").get(req.params.id);
  if (!s) return res.status(404).json({ error: "Not found" });

  const {
    status, additional_info, admin_notes, post_target,
    submitted_at, approved_at, view_count, likes
  } = req.body || {};

  const newStatus = status || s.status;
  let approved = approved_at !== undefined ? approved_at : s.approved_at;
  if (PUBLIC_STATUSES.has(newStatus) && !approved) approved = now();
  if (!PUBLIC_STATUSES.has(newStatus)) {
    // keep existing or allow explicit clear
    if (approved_at === null || approved_at === "") approved = null;
  }

  db.prepare(
    `UPDATE submissions SET
      status = ?,
      additional_info = ?,
      admin_notes = ?,
      post_target = ?,
      submitted_at = ?,
      approved_at = ?,
      view_count = ?,
      likes = ?,
      updated_at = ?
     WHERE id = ?`
  ).run(
    newStatus,
    additional_info !== undefined ? additional_info : s.additional_info,
    admin_notes !== undefined ? admin_notes : s.admin_notes,
    post_target === "news" ? "news" : (post_target === "review" ? "review" : s.post_target),
    submitted_at || s.submitted_at,
    approved,
    view_count !== undefined ? Math.max(0, parseInt(view_count, 10) || 0) : s.view_count,
    likes !== undefined ? Math.max(0, parseInt(likes, 10) || 0) : s.likes,
    now(),
    s.id
  );

  log("set_status", "submission", s.id, newStatus, req.user.email);
  const updated = db.prepare("SELECT * FROM submissions WHERE id = ?").get(s.id);
  res.json({ submission: updated });
});

router.get("/admin/documents", adminRequired, (req, res) => {
  const rows = db.prepare(
    `SELECT d.*, c.full_name AS client_name FROM documents d
     LEFT JOIN clients c ON c.id = d.client_id WHERE d.deleted = 0 ORDER BY d.uploaded_at DESC`
  ).all();
  res.json({
    documents: rows.map(d => ({
      ...d,
      dataUrl: d.data_url || (d.stored_name ? `/uploads/${d.stored_name}` : null)
    }))
  });
});

router.get("/admin/activity", adminRequired, (req, res) => {
  const rows = db.prepare("SELECT * FROM activity ORDER BY at DESC LIMIT 200").all();
  res.json({ activity: rows });
});

router.get("/admin/settings", adminRequired, (req, res) => {
  res.json({
    email: req.user.email,
    name: req.user.full_name,
    role: req.user.role
  });
});

module.exports = router;
