import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(path.join(config.dataDir, 'pellewallet.db'));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id                 INTEGER PRIMARY KEY,
  token              TEXT NOT NULL UNIQUE,   -- segreto del cliente (link della tessera)
  code               TEXT NOT NULL UNIQUE,   -- codice mostrato nel QR, letto dallo staff
  name               TEXT NOT NULL,
  email              TEXT,
  birth_month        INTEGER,
  birth_day          INTEGER,
  news_opt_in        INTEGER NOT NULL DEFAULT 0,
  stamps             INTEGER NOT NULL DEFAULT 0,
  total_stamps       INTEGER NOT NULL DEFAULT 0,
  last_birthday_year INTEGER,
  last_stamp_at      TEXT,
  created_at         TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS rewards (
  id          INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,                 -- welcome | stamps | birthday
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at  TEXT,
  redeemed_at TEXT
);
CREATE INDEX IF NOT EXISTS rewards_customer ON rewards(customer_id);

CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,                 -- signup | stamp | unstamp | reward | redeem | birthday
  amount      INTEGER,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS events_type_date ON events(type, created_at);

CREATE TABLE IF NOT EXISTS push_subs (
  id          INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Persone dello staff, ognuna con il proprio PIN (salvato come HMAC, mai in chiaro).
-- gen cambia quando cambia il PIN o la persona viene disattivata: chiude le sue sessioni.
CREATE TABLE IF NOT EXISTS staff (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  pin_key    TEXT NOT NULL UNIQUE,
  gen        INTEGER NOT NULL DEFAULT 1,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Premi che si possono prendere con i punti, modificabili dai proprietari.
CREATE TABLE IF NOT EXISTS catalog (
  id         INTEGER PRIMARY KEY,
  emoji      TEXT NOT NULL DEFAULT '🎁',
  title      TEXT NOT NULL,
  points     INTEGER NOT NULL,
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Ogni movimento di punti: spese, premi riscattati, conversione dei timbri, scadenze, correzioni.
CREATE TABLE IF NOT EXISTS ledger (
  id           INTEGER PRIMARY KEY,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,                -- purchase | redeem | convert | expire | adjust
  amount_cents INTEGER,                      -- importo pagato (solo purchase)
  points       INTEGER NOT NULL,             -- positivi o negativi
  catalog_id   INTEGER,
  label        TEXT,                         -- premio riscattato o nota della correzione
  staff_id     INTEGER,
  staff_name   TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  voided_at    TEXT,
  voided_by    TEXT
);
CREATE INDEX IF NOT EXISTS ledger_customer ON ledger(customer_id, id);
CREATE INDEX IF NOT EXISTS ledger_date ON ledger(kind, created_at);

-- Casella notifiche personale della tessera.
CREATE TABLE IF NOT EXISTS inbox (
  id          INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,                 -- welcome | birthday | unlocked | expiry | expired | gift
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  read_at     TEXT
);
CREATE INDEX IF NOT EXISTS inbox_customer ON inbox(customer_id, id);

CREATE TABLE IF NOT EXISTS announcements (
  id         INTEGER PRIMARY KEY,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  recipients INTEGER NOT NULL DEFAULT 0,
  delivered  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Migrazioni per i database creati prima delle nuove colonne.
const customerCols = new Set(db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name));
if (!customerCols.has('password_hash')) db.exec('ALTER TABLE customers ADD COLUMN password_hash TEXT');
if (!customerCols.has('points')) db.exec('ALTER TABLE customers ADD COLUMN points INTEGER NOT NULL DEFAULT 0');
if (!customerCols.has('last_activity_at')) db.exec('ALTER TABLE customers ADD COLUMN last_activity_at TEXT');
if (!customerCols.has('points_warned_at')) db.exec('ALTER TABLE customers ADD COLUMN points_warned_at TEXT');
db.exec('CREATE INDEX IF NOT EXISTS customers_email ON customers(email)');
db.exec(`CREATE TABLE IF NOT EXISTS announcement_reads (
  customer_id     INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  read_at         TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (customer_id, announcement_id)
)`);
const announcementCols = new Set(db.prepare('PRAGMA table_info(announcements)').all().map((c) => c.name));
if (!announcementCols.has('deleted_at')) db.exec('ALTER TABLE announcements ADD COLUMN deleted_at TEXT');

export function getSetting(key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

/** Esegue fn dentro una transazione. */
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function addReward(customerId, kind, days) {
  const expires = days > 0 ? `+${days} days` : null;
  db.prepare(`INSERT INTO rewards (customer_id, kind, expires_at)
              VALUES (?, ?, CASE WHEN ? IS NULL THEN NULL ELSE datetime('now', ?) END)`)
    .run(customerId, kind, expires, expires);
  logEvent(customerId, 'reward', null);
}

export function logEvent(customerId, type, amount = null) {
  db.prepare('INSERT INTO events (customer_id, type, amount) VALUES (?, ?, ?)').run(customerId, type, amount);
}

export function activeRewards(customerId) {
  return db.prepare(`SELECT id, kind, created_at, expires_at FROM rewards
                     WHERE customer_id = ? AND redeemed_at IS NULL
                       AND (expires_at IS NULL OR expires_at > datetime('now'))
                     ORDER BY expires_at IS NULL, expires_at, id`).all(customerId);
}
