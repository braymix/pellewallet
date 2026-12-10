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

// Prenotazioni dei tavoli. Date e orari sono nel fuso del locale ("YYYY-MM-DD", "HH:MM").
db.exec(`
-- Servizi prenotabili (pranzo, cena...), con orari di arrivo e capienza in coperti.
CREATE TABLE IF NOT EXISTS booking_services (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  weekdays      TEXT NOT NULL DEFAULT '0123456', -- giorni aperti, 0 = domenica
  first_time    TEXT NOT NULL,                   -- primo orario di arrivo
  last_time     TEXT NOT NULL,                   -- ultimo orario di arrivo
  step_minutes  INTEGER NOT NULL DEFAULT 30,
  capacity      INTEGER NOT NULL,                -- coperti per servizio
  slot_capacity INTEGER NOT NULL DEFAULT 0,      -- coperti per orario di arrivo, 0 = nessun limite
  active        INTEGER NOT NULL DEFAULT 1
);

-- Chiusure e giorni speciali: capacity NULL = chiuso, altrimenti capienza diversa dal solito.
-- service_id NULL vale per tutti i servizi del giorno.
CREATE TABLE IF NOT EXISTS booking_closures (
  id         INTEGER PRIMARY KEY,
  date       TEXT NOT NULL,
  service_id INTEGER REFERENCES booking_services(id) ON DELETE CASCADE,
  capacity   INTEGER,
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS booking_closures_date ON booking_closures(date);

-- Tavoli della sala, da assegnare alle prenotazioni.
CREATE TABLE IF NOT EXISTS booking_tables (
  id     INTEGER PRIMARY KEY,
  name   TEXT NOT NULL,
  seats  INTEGER NOT NULL DEFAULT 4,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS bookings (
  id          INTEGER PRIMARY KEY,
  token       TEXT NOT NULL UNIQUE,            -- per il link che il cliente usa per vederla o disdirla
  date        TEXT NOT NULL,
  service_id  INTEGER NOT NULL REFERENCES booking_services(id),
  time        TEXT NOT NULL,
  party       INTEGER NOT NULL,
  name        TEXT NOT NULL,
  phone       TEXT,
  email       TEXT,
  notes       TEXT,
  table_name  TEXT,
  status      TEXT NOT NULL,                   -- pending | confirmed | arrived | noshow | cancelled | rejected
  source      TEXT NOT NULL,                   -- online | staff
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS bookings_day ON bookings(date, service_id);
CREATE INDEX IF NOT EXISTS bookings_status ON bookings(status, date);
CREATE INDEX IF NOT EXISTS bookings_customer ON bookings(customer_id);

-- Storico di ogni prenotazione: chi l'ha creata, modificata, confermata...
CREATE TABLE IF NOT EXISTS booking_log (
  id         INTEGER PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  action     TEXT NOT NULL,
  detail     TEXT,
  by_name    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS booking_log_booking ON booking_log(booking_id);

-- Telefoni dello staff che ricevono le notifiche delle nuove richieste di prenotazione.
-- Valgono finché la persona è attiva e non cambia PIN (gen), come le sessioni.
CREATE TABLE IF NOT EXISTS staff_push_subs (
  id         INTEGER PRIMARY KEY,
  role       TEXT NOT NULL,                  -- staff | admin
  staff_id   INTEGER NOT NULL DEFAULT 0,     -- 0 = PIN condiviso o proprietari
  gen        INTEGER NOT NULL DEFAULT 0,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// Telefonate di conferma alle prenotazioni online: quando è stata confermata a voce e quanti tentativi a vuoto.
const bookingCols = new Set(db.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name));
if (!bookingCols.has('called_at')) db.exec('ALTER TABLE bookings ADD COLUMN called_at TEXT');
if (!bookingCols.has('call_attempts')) db.exec('ALTER TABLE bookings ADD COLUMN call_attempts INTEGER NOT NULL DEFAULT 0');
if (!bookingCols.has('last_call_at')) db.exec('ALTER TABLE bookings ADD COLUMN last_call_at TEXT');
if (!bookingCols.has('reminded_at')) db.exec('ALTER TABLE bookings ADD COLUMN reminded_at TEXT');

// Lingua di clienti e telefoni dello staff: le notifiche push arrivano nella loro lingua (null = italiano).
if (!customerCols.has('lang')) db.exec('ALTER TABLE customers ADD COLUMN lang TEXT');
const staffPushCols = new Set(db.prepare('PRAGMA table_info(staff_push_subs)').all().map((c) => c.name));
if (!staffPushCols.has('lang')) db.exec('ALTER TABLE staff_push_subs ADD COLUMN lang TEXT');

// Menù, foto e giornate speciali.
db.exec(`
-- Foto caricate dai proprietari, salvate nel database così finiscono nel backup notturno.
CREATE TABLE IF NOT EXISTS media (
  id         INTEGER PRIMARY KEY,
  mime       TEXT NOT NULL,
  data       BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Un menù si mostra nei giorni della settimana indicati (weekdays, '' = solo nelle giornate speciali)
-- per un servizio (service_id) o per tutti (NULL).
CREATE TABLE IF NOT EXISTS menus (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT,
  price_cents INTEGER,                         -- prezzo fisso a persona, se c'è
  weekdays    TEXT NOT NULL DEFAULT '',
  service_id  INTEGER REFERENCES booking_services(id) ON DELETE SET NULL,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS menu_items (
  id          INTEGER PRIMARY KEY,
  menu_id     INTEGER NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
  section     TEXT,                            -- es. Antipasti, Primi
  name        TEXT NOT NULL,
  description TEXT,
  price_cents INTEGER,
  sort        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS menu_items_menu ON menu_items(menu_id, sort);

CREATE TABLE IF NOT EXISTS menu_photos (
  id       INTEGER PRIMARY KEY,
  menu_id  INTEGER NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
  media_id INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  sort     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS menu_photos_menu ON menu_photos(menu_id, sort);

-- Giornate speciali (serata gnocco fritto, pranzo di Natale...): menù speciale al posto di quelli
-- di tutti i giorni, foto, e se serve una capienza diversa (gestita come riga di booking_closures).
CREATE TABLE IF NOT EXISTS special_days (
  id           INTEGER PRIMARY KEY,
  date         TEXT NOT NULL,
  service_id   INTEGER REFERENCES booking_services(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  description  TEXT,
  menu_id      INTEGER REFERENCES menus(id) ON DELETE SET NULL,
  media_id     INTEGER REFERENCES media(id) ON DELETE SET NULL,
  closure_id   INTEGER REFERENCES booking_closures(id) ON DELETE SET NULL,
  announced_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS special_days_date ON special_days(date);
`);
if (!announcementCols.has('url')) db.exec('ALTER TABLE announcements ADD COLUMN url TEXT');

// Traduzioni dei testi del menù scritte dai proprietari: JSON { "en": { "title": "...", ... }, ... }.
// I campi normali restano in italiano e valgono quando una traduzione manca.
for (const table of ['menus', 'menu_items', 'special_days']) {
  const cols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  if (!cols.has('translations')) db.exec(`ALTER TABLE ${table} ADD COLUMN translations TEXT`);
}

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
