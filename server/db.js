const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");
const bcrypt = require("bcryptjs");
const { v4: uuidv4 } = require("uuid");

const dbPath = process.env.DATABASE_PATH || path.join(__dirname, "..", "data", "tcb.sqlite");
const dir = path.dirname(dbPath);
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      country TEXT DEFAULT '',
      country_code TEXT DEFAULT '',
      role TEXT NOT NULL DEFAULT 'client',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS clients (
      id TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL COLLATE NOCASE,
      country TEXT DEFAULT '',
      country_code TEXT DEFAULT '',
      status TEXT DEFAULT 'active',
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS submissions (
      id TEXT PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      client_id TEXT NOT NULL,
      user_id TEXT,
      additional_info TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending_review',
      post_target TEXT NOT NULL DEFAULT 'review',
      admin_notes TEXT DEFAULT '',
      submitted_at TEXT NOT NULL,
      approved_at TEXT,
      updated_at TEXT NOT NULL,
      view_count INTEGER NOT NULL DEFAULT 0,
      likes INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (client_id) REFERENCES clients(id)
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      submission_id TEXT NOT NULL,
      slot INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL,
      size INTEGER DEFAULT 0,
      type TEXT DEFAULT '',
      title TEXT DEFAULT '',
      description TEXT DEFAULT '',
      admin_notes TEXT DEFAULT '',
      stored_name TEXT,
      data_url TEXT,
      uploaded_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (client_id) REFERENCES clients(id),
      FOREIGN KEY (submission_id) REFERENCES submissions(id)
    );

    CREATE TABLE IF NOT EXISTS activity (
      id TEXT PRIMARY KEY,
      action TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      details TEXT DEFAULT '',
      admin TEXT DEFAULT '',
      at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reaction_sessions (
      submission_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      reacted INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (submission_id, session_id)
    );

    CREATE INDEX IF NOT EXISTS idx_subs_status ON submissions(status);
    CREATE INDEX IF NOT EXISTS idx_subs_client ON submissions(client_id);
    CREATE INDEX IF NOT EXISTS idx_docs_sub ON documents(submission_id);
    CREATE INDEX IF NOT EXISTS idx_clients_email ON clients(email);
  `);
}

function ensureAdmin() {
  const email = (process.env.ADMIN_EMAIL || "admin@synature.ai").toLowerCase();
  const password = process.env.ADMIN_PASSWORD || "SynatureAdmin2026!";
  const name = process.env.ADMIN_NAME || "Site Administrator";

  const existing = db.prepare("SELECT id FROM users WHERE email = ? AND role = 'admin'").get(email);
  if (existing) return;

  const anyAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  if (anyAdmin) return;

  const now = new Date().toISOString();
  const hash = bcrypt.hashSync(password, 12);
  db.prepare(
    `INSERT INTO users (id, full_name, email, password_hash, country, country_code, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, '', '', 'admin', ?, ?)`
  ).run(uuidv4(), name, email, hash, now, now);

  console.log(`[db] Bootstrap admin created: ${email}`);
}

function uid() {
  return "id-" + uuidv4().replace(/-/g, "").slice(0, 16);
}

function now() {
  return new Date().toISOString();
}

initSchema();
ensureAdmin();

module.exports = { db, uid, now };
