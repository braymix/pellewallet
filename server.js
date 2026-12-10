import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { config } from './src/config.js';
import { db, tx, getSetting, setSetting, addReward, logEvent, activeRewards } from './src/db.js';
import { initPush, getPublicKey, sendToCustomer, sendToSubs, sendToStaff } from './src/push.js';
import { notify, inboxFor, markRead } from './src/inbox.js';
import { menuView, specialView, menusForDay, upcomingSpecials, pruneMedia, sniffImage, cleanTranslations } from './src/menus.js';
import { startScheduler } from './src/birthday.js';
import { loyaltySettings, saveLoyaltySettings, pointsFor, activeCatalog, migrateToPoints } from './src/points.js';
import {
  bookingSettings, saveBookingSettings, ensureBookingDefaults, bookingInfo, publicDay, publicCalendar, checkBooking,
  dayPlan, allServices, logBooking, bookingView, publicBookingView, validDate, validTime, addDays, today,
  worseningWarning, serviceTimes, bookingIcs, ACTIVE, STATUSES,
} from './src/bookings.js';
import {
  generateCode, generateToken, normalizeCode, nowInTz, REWARD_LABELS, firstName, safeEqual, hashPassword, verifyPassword,
} from './src/util.js';
import { i18nMiddleware, T, M, P, D, C, render, renderKnown } from './src/i18n.js';
import { isLang } from './public/i18n-core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
app.use(i18nMiddleware);

initPush();
migrateToPoints();
ensureBookingDefaults();

// ---------------------------------------------------------------- sessioni staff/admin

let SESSION_SECRET = getSetting('session_secret');
if (!SESSION_SECRET) {
  SESSION_SECRET = crypto.randomBytes(32).toString('hex');
  setSetting('session_secret', SESSION_SECRET);
}
const SESSION_DAYS = { staff: 180, admin: 30 };
const secureCookie = config.publicUrl.startsWith('https://') ? '; Secure' : '';

// La firma dipende anche dai PIN: cambiandone uno nel .env si chiudono tutte le sessioni aperte
// (es. un dipendente che se ne va col telefono ancora loggato).
const SESSION_KEY = crypto.createHash('sha256').update(`${SESSION_SECRET}|${config.staffPin}|${config.adminPin}`).digest();
const sign = (v) => crypto.createHmac('sha256', SESSION_KEY).update(v).digest('base64url');

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Cookie di sessione: ruolo.idStaff.gen.scadenza.firma
// - admin: i proprietari (idStaff 0)
// - staff con id > 0: una persona con il suo PIN; vale finché è attiva e il PIN non cambia (gen)
// - staff con id 0: il PIN condiviso STAFF_PIN, valido solo finché non esiste nessun PIN personale
const OWNERS = { id: 0, name: 'Proprietari' };
const SHARED_STAFF = { id: 0, name: 'Bancone' };
const activeStaffCount = () => db.prepare('SELECT COUNT(*) AS n FROM staff WHERE active = 1').get().n;

function readSession(req) {
  const parts = (parseCookies(req).pw_sess || '').split('.');
  if (parts.length !== 5) return null;
  const [role, sid, gen, exp, sig] = parts;
  if (!SESSION_DAYS[role] || Number(exp) < Date.now()) return null;
  if (!safeEqual(sig, sign(`${role}.${sid}.${gen}.${exp}`))) return null;
  if (role === 'admin') return { role, staff: OWNERS };
  if (sid === '0') return activeStaffCount() === 0 ? { role, staff: SHARED_STAFF } : null;
  const st = db.prepare('SELECT id, name, gen FROM staff WHERE id = ? AND active = 1').get(Number(sid));
  return st && String(st.gen) === gen ? { role, staff: { id: st.id, name: st.name } } : null;
}

function setSession(res, role, staff = { id: 0, gen: 0 }) {
  const maxAge = SESSION_DAYS[role] * 86400;
  const v = `${role}.${staff.id}.${staff.gen ?? 0}.${Date.now() + maxAge * 1000}`;
  res.setHeader('Set-Cookie', `pw_sess=${v}.${sign(v)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookie}`);
}

const requireRole = (...roles) => (req, res, next) => {
  const sess = readSession(req);
  if (sess && (roles.includes(sess.role) || sess.role === 'admin')) {
    req.role = sess.role;
    req.staff = sess.staff;
    return next();
  }
  res.status(401).json({ error: 'Accesso richiesto' });
};

// I PIN personali sono salvati come HMAC: si possono cercare senza tenerli in chiaro.
let PIN_SECRET = getSetting('pin_secret');
if (!PIN_SECRET) {
  PIN_SECRET = crypto.randomBytes(32).toString('hex');
  setSetting('pin_secret', PIN_SECRET);
}
const pinKey = (pin) => crypto.createHmac('sha256', PIN_SECRET).update(String(pin)).digest('base64url');

// Limitatore in memoria: al massimo `max` eventi per chiave in una finestra di `windowMs`.
function makeLimiter(max, windowMs) {
  const hits = new Map();
  return {
    blocked(key) {
      const r = hits.get(key);
      return !!r && r.until > Date.now() && r.count >= max;
    },
    hit(key) {
      const now = Date.now();
      if (hits.size > 10_000) for (const [k, r] of hits) if (r.until < now) hits.delete(k);
      const r = hits.get(key);
      if (!r || r.until < now) hits.set(key, { count: 1, until: now + windowMs });
      else r.count++;
    },
    reset(key) { hits.delete(key); },
  };
}

// Chiave per IP: per IPv6 si usa la /64, perché chi ne ha una può cambiare indirizzo a piacere.
function ipKey(req) {
  const ip = String(req.ip || '').replace(/^::ffff:/, '');
  return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
}

// Tentativi di PIN: 6 errori per IP ogni 15 minuti, e in tutto non più di 20 l'ora per ruolo,
// così nemmeno chi ha molti IP può provare tutti i PIN. Le sessioni già aperte non ne risentono.
const pinFailsByIp = makeLimiter(6, 15 * 60_000);
const pinFailsByRole = makeLimiter(20, 60 * 60_000);
function pinGuard(req, res, role) {
  if (pinFailsByIp.blocked(ipKey(req)) || pinFailsByRole.blocked(role)) {
    res.status(429).json({ error: 'Troppi tentativi, riprova tra qualche minuto' });
    return false;
  }
  return true;
}
function pinFailed(req, res, role) {
  pinFailsByIp.hit(ipKey(req));
  pinFailsByRole.hit(role);
  res.status(401).json({ error: 'PIN errato' });
}

app.post('/api/staff/login', (req, res) => {
  if (!pinGuard(req, res, 'staff')) return;
  const pin = String(req.body?.pin ?? '');
  const person = pin && db.prepare('SELECT id, name, gen FROM staff WHERE pin_key = ? AND active = 1').get(pinKey(pin));
  if (person) {
    pinFailsByIp.reset(ipKey(req));
    setSession(res, 'staff', person);
    return res.json({ ok: true, role: 'staff', name: person.name });
  }
  if (pin && activeStaffCount() === 0 && safeEqual(pin, config.staffPin)) {
    pinFailsByIp.reset(ipKey(req));
    setSession(res, 'staff');
    return res.json({ ok: true, role: 'staff', name: SHARED_STAFF.name });
  }
  pinFailed(req, res, 'staff');
});

app.post('/api/admin/login', (req, res) => {
  if (!pinGuard(req, res, 'admin')) return;
  if (!safeEqual(String(req.body?.pin ?? ''), config.adminPin)) return pinFailed(req, res, 'admin');
  pinFailsByIp.reset(ipKey(req));
  setSession(res, 'admin');
  res.json({ ok: true, role: 'admin' });
});

app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', `pw_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookie}`);
  res.json({ ok: true });
});
app.get('/api/session', (req, res) => {
  const sess = readSession(req);
  res.json({ role: sess?.role ?? null, staffName: sess?.staff.name ?? null });
});

// ---------------------------------------------------------------- pubblico

app.get('/api/config', (req, res) => {
  const rules = loyaltySettings();
  res.json({
    businessName: config.businessName,
    pointsPerEuro: rules.pointsPerEuro,
    pointsExpiryMonths: rules.pointsExpiryMonths,
    inactiveDeleteMonths: config.inactiveDeleteMonths,
    catalog: activeCatalog(),
  });
});

app.get('/api/vapid', (req, res) => res.json({ publicKey: getPublicKey() }));

// Manifest dinamico: l'app installata riapre sempre la tessera di quel cliente.
app.get('/manifest.webmanifest', (req, res) => {
  const t = typeof req.query.t === 'string' && /^[\w-]{20,64}$/.test(req.query.t) ? req.query.t : null;
  // Il libro delle prenotazioni si installa come app a parte sul telefono dello staff (su iPhone serve per le notifiche).
  const libro = req.query.app === 'libro';
  const tr = req.tr.t;
  res.type('application/manifest+json').json({
    ...(libro && { id: '/libro' }),
    name: libro ? `${config.businessName} — ${tr('Prenotazioni')}` : `${config.businessName} — ${tr('Tessera caffè')}`,
    short_name: libro ? tr('Prenotazioni') : config.businessName,
    start_url: libro ? '/libro' : t ? `/card?t=${t}` : '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f6efe6',
    theme_color: '#5a3320',
    lang: req.lang,
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  });
});

// QR per il poster da appendere al bancone: porta alla pagina di iscrizione.
app.get('/api/signup-qr.svg', async (req, res) => {
  const svg = await QRCode.toString(`${config.publicUrl}/`, { type: 'svg', margin: 1, color: { dark: '#3b2114', light: '#0000' } });
  res.type('image/svg+xml').send(svg);
});

// ---------------------------------------------------------------- cliente

function cleanText(v, max) {
  return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

const signupsByIp = makeLimiter(20, 60 * 60_000);
const MIN_PASSWORD = 6;
const validEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

/** Controlla email e password facoltative; restituisce un messaggio d'errore o null. */
function credentialsError(email, password, exceptId = 0) {
  if (email && !validEmail(email)) return 'Email non valida';
  if (!password) return null;
  if (!email) return "Per usare la password serve anche l'email";
  if (password.length < MIN_PASSWORD) return M('La password deve avere almeno {n} caratteri', { n: MIN_PASSWORD });
  if (password.length > 200) return 'Password troppo lunga';
  const taken = db.prepare('SELECT 1 FROM customers WHERE email = ? AND password_hash IS NOT NULL AND id <> ?').get(email, exceptId);
  if (taken) return "C'è già una tessera protetta con questa email: usa \"Recupera la tessera\"";
  return null;
}

app.post('/api/signup', (req, res) => {
  const b = req.body || {};
  const name = cleanText(b.name, 60);
  const email = cleanText(b.email, 120).toLowerCase() || null;
  const password = typeof b.password === 'string' ? b.password : '';
  const month = b.birthMonth ? Number(b.birthMonth) : null;
  const day = b.birthDay ? Number(b.birthDay) : null;

  if (signupsByIp.blocked(ipKey(req))) return res.status(429).json({ error: 'Troppe iscrizioni da questa rete, riprova più tardi' });
  if (!name) return res.status(400).json({ error: 'Scrivi il tuo nome' });
  if (!b.privacy) return res.status(400).json({ error: "Serve l'accettazione dell'informativa privacy" });
  const credErr = credentialsError(email, password);
  if (credErr) return res.status(400).json({ error: credErr });
  if ((month || day) && !validBirthday(month, day)) return res.status(400).json({ error: 'Data di compleanno non valida' });
  signupsByIp.hit(ipKey(req));

  const token = generateToken();
  const customer = tx(() => {
    let code;
    do code = generateCode(); while (db.prepare('SELECT 1 FROM customers WHERE code = ?').get(code));
    const { lastInsertRowid: id } = db.prepare(`
      INSERT INTO customers (token, code, name, email, password_hash, birth_month, birth_day, news_opt_in, last_activity_at, lang)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)`).run(token, code, name, email, password ? hashPassword(password) : null, month, day, b.newsOptIn ? 1 : 0, req.lang);
    logEvent(id, 'signup');
    addReward(id, 'welcome', config.welcomeRewardDays);
    return { id, code };
  });
  notify(customer.id, {
    kind: 'welcome', push: false,
    title: M('Benvenuto, {name}! ☕', { name: firstName(name) }),
    body: M('Il primo caffè è offerto da noi: mostra il QR della tessera al bancone. Da ora ogni euro speso diventa punti.'),
  });
  res.status(201).json({ token, code: customer.code });
});

// Recupero della tessera su un altro telefono con email e password.
const recoverByIp = makeLimiter(10, 15 * 60_000);
const recoverByEmail = makeLimiter(10, 60 * 60_000);
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

app.post('/api/recover', (req, res) => {
  const email = cleanText(req.body?.email, 120).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password) return res.status(400).json({ error: 'Scrivi email e password' });
  if (recoverByIp.blocked(ipKey(req)) || recoverByEmail.blocked(email)) {
    return res.status(429).json({ error: 'Troppi tentativi, riprova tra un po\'' });
  }
  const c = db.prepare('SELECT id, token, password_hash FROM customers WHERE email = ? AND password_hash IS NOT NULL').get(email);
  // Verifica anche quando l'email non esiste, così i tempi di risposta non rivelano chi è iscritto.
  if (!verifyPassword(password, c?.password_hash ?? DUMMY_HASH) || !c) {
    recoverByIp.hit(ipKey(req));
    recoverByEmail.hit(email);
    return res.status(401).json({ error: 'Email o password sbagliate' });
  }
  logEvent(c.id, 'recover');
  res.json({ token: c.token });
});

function validBirthday(m, d) {
  if (!Number.isInteger(m) || !Number.isInteger(d) || m < 1 || m > 12 || d < 1) return false;
  return d <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

function requireCustomer(req, res, next) {
  const token = req.get('x-card-token');
  const c = token && db.prepare('SELECT * FROM customers WHERE token = ?').get(token);
  if (!c) return res.status(401).json({ error: 'Tessera non trovata' });
  // La lingua scelta sulla tessera vale anche per le notifiche push.
  const h = req.get('x-lang');
  if (isLang(h) && h !== c.lang) {
    db.prepare('UPDATE customers SET lang = ? WHERE id = ?').run(h, c.id);
    c.lang = h;
  }
  req.customer = c;
  next();
}

const formatReward = (r, lang) => ({ id: r.id, kind: r.kind, label: T(lang).t(REWARD_LABELS[r.kind] || 'Caffè omaggio'), expiresAt: r.expires_at });

app.get('/api/me', requireCustomer, (req, res) => {
  const c = req.customer;
  res.json({
    businessName: config.businessName,
    name: c.name,
    code: c.code,
    points: c.points,
    pointsPerEuro: loyaltySettings().pointsPerEuro,
    pointsExpiryMonths: loyaltySettings().pointsExpiryMonths,
    catalog: activeCatalog(),
    history: ledgerView(recentLedger(c.id, 12), { lang: req.lang }),
    // Novità eliminate dai proprietari: la tessera chiude la notifica se è ancora sul telefono.
    removedNews: db.prepare(`SELECT id FROM announcements WHERE deleted_at > datetime('now', '-30 days')`).all().map((r) => r.id),
    newsOptIn: !!c.news_opt_in,
    hasBirthday: !!c.birth_month,
    email: c.email,
    hasPassword: !!c.password_hash,
    memberSince: c.created_at,
    rewards: activeRewards(c.id).map((r) => formatReward(r, req.lang)),
    inbox: inboxFor(c.id, req.lang),
    bookingEnabled: bookingSettings().enabled,
    specials: upcomingSpecials(today(), 30, req.lang).slice(0, 5),
    bookings: db.prepare(`SELECT * FROM bookings WHERE customer_id = ? AND date >= ? ORDER BY date, time LIMIT 10`)
      .all(c.id, addDays(today(), -1)).map(publicBookingView),
  });
});

// Il QR della tessera contiene codice, ora e firma: vale QR_TTL secondi, così uno screenshot
// passato a un amico (o una foto rubata al bancone) smette presto di funzionare.
let QR_SECRET = getSetting('qr_secret');
if (!QR_SECRET) {
  QR_SECRET = crypto.randomBytes(32).toString('hex');
  setSetting('qr_secret', QR_SECRET);
}
const QR_TTL = 90;
const qrSig = (code, ts36) => crypto.createHmac('sha256', QR_SECRET).update(`${code}.${ts36}`).digest('base64url').slice(0, 12);

/** Legge ciò che arriva dallo scanner o dalla tastiera dello staff. */
function parseScan(raw) {
  const m = /^PW:([A-Z0-9]+)\.([a-z0-9]+)\.([\w-]+)$/i.exec(String(raw || '').trim());
  if (!m) return { code: normalizeCode(raw), verified: false }; // codice digitato o vecchio QR fisso
  const code = m[1].toUpperCase();
  const ts36 = m[2].toLowerCase();
  if (!safeEqual(m[3], qrSig(code, ts36))) return { error: 'QR non valido' }; // tradotti dal middleware
  if (Math.abs(Date.now() / 1000 - parseInt(ts36, 36)) > QR_TTL) {
    return { error: 'QR scaduto: chiedi al cliente di riaprire la tessera (niente screenshot)' };
  }
  return { code, verified: true };
}

app.get('/api/me/qr.svg', requireCustomer, async (req, res) => {
  const code = req.customer.code;
  const ts36 = Math.floor(Date.now() / 1000).toString(36);
  const svg = await QRCode.toString(`PW:${code}.${ts36}.${qrSig(code, ts36)}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#2a160c', light: '#ffffff' } });
  res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
});

app.post('/api/me/credentials', requireCustomer, (req, res) => {
  const c = req.customer;
  if (c.password_hash) return res.status(409).json({ error: 'La tessera ha già una password' });
  const email = cleanText(req.body?.email, 120).toLowerCase() || null;
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password) return res.status(400).json({ error: 'Scrivi email e password' });
  const credErr = credentialsError(email, password, c.id);
  if (credErr) return res.status(400).json({ error: credErr });
  db.prepare('UPDATE customers SET email = ?, password_hash = ? WHERE id = ?').run(email, hashPassword(password), c.id);
  res.json({ ok: true });
});

app.post('/api/me/push', requireCustomer, (req, res) => {
  const { endpoint, keys } = req.body || {};
  if (typeof endpoint !== 'string' || !endpoint.startsWith('https://') || !keys?.p256dh || !keys?.auth) {
    return res.status(400).json({ error: 'Iscrizione push non valida' });
  }
  db.prepare(`INSERT INTO push_subs (customer_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
              ON CONFLICT(endpoint) DO UPDATE SET customer_id = excluded.customer_id, p256dh = excluded.p256dh, auth = excluded.auth`)
    .run(req.customer.id, endpoint, String(keys.p256dh), String(keys.auth));
  res.json({ ok: true });
});

app.delete('/api/me/push', requireCustomer, (req, res) => {
  db.prepare('DELETE FROM push_subs WHERE customer_id = ? AND endpoint = ?').run(req.customer.id, String(req.body?.endpoint || ''));
  res.json({ ok: true });
});

app.post('/api/me/test-push', requireCustomer, async (req, res) => {
  const sent = await sendToCustomer(req.customer.id, {
    title: M('Ciao {name}! ☕', { name: firstName(req.customer.name) }),
    body: M('Le notifiche funzionano. Ti scriveremo solo per cose belle, promesso.'),
    url: '/card', tag: 'test',
  });
  res.json({ sent });
});

app.post('/api/me/inbox/read', requireCustomer, (req, res) => {
  const ids = req.body?.all ? 'all' : Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 100) : [];
  markRead(req.customer.id, ids, req.body?.read !== false);
  res.json({ inbox: inboxFor(req.customer.id, req.lang) });
});

app.post('/api/me/prefs', requireCustomer, (req, res) => {
  db.prepare('UPDATE customers SET news_opt_in = ? WHERE id = ?').run(req.body?.newsOptIn ? 1 : 0, req.customer.id);
  res.json({ ok: true });
});

app.delete('/api/me', requireCustomer, (req, res) => {
  db.prepare('DELETE FROM customers WHERE id = ?').run(req.customer.id); // cascade su premi, eventi, push
  res.json({ ok: true });
});

// ---------------------------------------------------------------- staff (bancone)

const UNDO_MINUTES = 10;
const secondsSince = (d) => (d ? Math.round((Date.now() - Date.parse(d.replace(' ', 'T') + 'Z')) / 1000) : null);

const recentLedger = (customerId, limit) =>
  db.prepare('SELECT * FROM ledger WHERE customer_id = ? ORDER BY id DESC LIMIT ?').all(customerId, limit);

function ledgerView(rows, { staff = false, lang } = {}) {
  return rows.map((l) => ({
    id: l.id,
    kind: l.kind,
    amountCents: l.amount_cents,
    points: l.points,
    label: renderKnown(l.label, lang),
    createdAt: l.created_at,
    voided: !!l.voided_at,
    ...(staff && {
      staffName: l.staff_name,
      canUndo: !l.voided_at && ['purchase', 'redeem'].includes(l.kind) && secondsSince(l.created_at) < UNDO_MINUTES * 60,
    }),
  }));
}

function staffView(c, lang) {
  const { month, day } = nowInTz(config.timeZone);
  const rules = loyaltySettings();
  const lastPurchase = db.prepare(`SELECT created_at FROM ledger WHERE customer_id = ? AND kind = 'purchase' AND voided_at IS NULL
                                   ORDER BY id DESC LIMIT 1`).get(c.id);
  return {
    code: c.code,
    name: c.name,
    points: c.points,
    memberSince: c.created_at,
    birthdayToday: c.birth_month === month && c.birth_day === day,
    lastPurchaseSecondsAgo: secondsSince(lastPurchase?.created_at),
    rewards: activeRewards(c.id).map((r) => formatReward(r, lang)),
    catalog: activeCatalog(),
    ledger: ledgerView(recentLedger(c.id, 5), { staff: true, lang }),
    rules: { pointsPerEuro: rules.pointsPerEuro, confirmAboveEur: rules.confirmAboveEur, maxPurchaseEur: rules.maxPurchaseEur },
  };
}

function findByCode(req, res) {
  const c = db.prepare('SELECT * FROM customers WHERE code = ?').get(normalizeCode(req.params.code));
  if (!c) res.status(404).json({ error: 'Tessera non trovata' });
  return c;
}

const customerById = (id) => db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
const euro = (cents, locale = 'it-IT') => (cents / 100).toLocaleString(locale, { style: 'currency', currency: 'EUR' });

app.get('/api/staff/customer/:code', requireRole('staff'), (req, res) => {
  const scan = parseScan(req.params.code);
  if (scan.error) return res.status(409).json({ error: scan.error });
  const c = db.prepare('SELECT * FROM customers WHERE code = ?').get(scan.code);
  if (!c) return res.status(404).json({ error: 'Tessera non trovata' });
  res.json({ ...staffView(c, req.lang), scanVerified: scan.verified });
});

// Il cliente ha pagato: lo staff scrive l'importo dello scontrino e la tessera guadagna i punti.
app.post('/api/staff/customer/:code/purchase', requireRole('staff'), (req, res) => {
  const c = findByCode(req, res);
  if (!c) return;
  const rules = loyaltySettings();
  const cents = Number(req.body?.amountCents);
  if (!Number.isInteger(cents) || cents <= 0) return res.status(400).json({ error: 'Importo non valido' });
  if (cents > rules.maxPurchaseEur * 100) {
    return res.status(400).json({ error: M('Importo oltre il massimo di {amount}: chiedi ai proprietari', { amount: euro(rules.maxPurchaseEur * 100, req.tr.locale) }) });
  }
  if (cents > rules.confirmAboveEur * 100 && !req.body?.confirmed) {
    return res.status(409).json({ error: M('{amount} è un importo alto: confermi?', { amount: euro(cents, req.tr.locale) }), needsConfirm: true });
  }

  const earned = pointsFor(cents, rules.pointsPerEuro);
  const before = c.points;
  tx(() => {
    db.prepare(`INSERT INTO ledger (customer_id, kind, amount_cents, points, staff_id, staff_name)
                VALUES (?, 'purchase', ?, ?, ?, ?)`).run(c.id, cents, earned, req.staff.id || null, req.staff.name);
    db.prepare(`UPDATE customers SET points = points + ?, last_activity_at = datetime('now') WHERE id = ?`).run(earned, c.id);
  });

  // Notifica solo quando si sblocca un nuovo premio (il più alto appena raggiunto).
  const unlocked = activeCatalog().filter((i) => i.points > before && i.points <= before + earned).pop();
  if (unlocked) {
    notify(c.id, {
      kind: 'unlocked', url: '/card#premi',
      title: M('Hai {points}! ✨', { points: P(before + earned, '1 punto', '{n} punti') }),
      body: M('Grazie {name}! Ora puoi avere {emoji} {prize}: chiedilo quando vuoi.', { name: firstName(c.name), emoji: unlocked.emoji, prize: C(unlocked.title) }),
    }).catch(() => {});
  }
  res.json({ ...staffView(customerById(c.id), req.lang), earned, unlocked: unlocked ?? null });
});

// Riscatto di un premio del catalogo con i punti.
app.post('/api/staff/customer/:code/redeem', requireRole('staff'), (req, res) => {
  const c = findByCode(req, res);
  if (!c) return;
  const item = db.prepare('SELECT * FROM catalog WHERE id = ? AND active = 1').get(Number(req.body?.catalogId));
  if (!item) return res.status(404).json({ error: 'Premio non trovato' });
  const ok = tx(() => {
    const r = db.prepare(`UPDATE customers SET points = points - ?, last_activity_at = datetime('now')
                          WHERE id = ? AND points >= ?`).run(item.points, c.id, item.points);
    if (!r.changes) return false;
    db.prepare(`INSERT INTO ledger (customer_id, kind, points, catalog_id, label, staff_id, staff_name)
                VALUES (?, 'redeem', ?, ?, ?, ?, ?)`)
      .run(c.id, -item.points, item.id, M('{emoji} {prize}', { emoji: item.emoji, prize: C(item.title) }), req.staff.id || null, req.staff.name);
    return true;
  });
  if (!ok) return res.status(409).json({ error: 'Punti insufficienti' });
  res.json(staffView(customerById(c.id), req.lang));
});

// Omaggi a parte (benvenuto, compleanno, vecchie tessere completate).
app.post('/api/staff/reward/:id/redeem', requireRole('staff'), (req, res) => {
  const r = db.prepare(`UPDATE rewards SET redeemed_at = datetime('now')
                        WHERE id = ? AND redeemed_at IS NULL AND (expires_at IS NULL OR expires_at > datetime('now'))
                        RETURNING customer_id`).get(Number(req.params.id));
  if (!r) return res.status(409).json({ error: 'Omaggio già usato o scaduto' });
  db.prepare(`UPDATE customers SET last_activity_at = datetime('now') WHERE id = ?`).run(r.customer_id);
  logEvent(r.customer_id, 'redeem');
  res.json(staffView(customerById(r.customer_id), req.lang));
});

/** Annulla un movimento restituendo o togliendo i punti. Lo staff solo entro UNDO_MINUTES. */
function undoEntry(id, by, { owner }) {
  return tx(() => {
    const l = db.prepare('SELECT * FROM ledger WHERE id = ?').get(id);
    if (!l || l.voided_at || !['purchase', 'redeem', 'adjust'].includes(l.kind)) return { error: 'Operazione non annullabile' };
    if (!owner && (l.kind === 'adjust' || secondsSince(l.created_at) > UNDO_MINUTES * 60)) {
      return { error: M('Si può annullare solo entro {n} minuti: chiedi ai proprietari', { n: UNDO_MINUTES }) };
    }
    const r = db.prepare('UPDATE customers SET points = points - ? WHERE id = ? AND points - ? >= 0').run(l.points, l.customer_id, l.points);
    if (!r.changes) return { error: 'I punti di questa spesa sono già stati usati: correggi dal pannello' };
    db.prepare(`UPDATE ledger SET voided_at = datetime('now'), voided_by = ? WHERE id = ?`).run(by, id);
    return { customerId: l.customer_id };
  });
}

app.post('/api/staff/ledger/:id/undo', requireRole('staff'), (req, res) => {
  const r = undoEntry(Number(req.params.id), req.staff.name, { owner: req.role === 'admin' });
  if (r.error) return res.status(409).json({ error: r.error });
  res.json(staffView(customerById(r.customerId), req.lang));
});

// ---------------------------------------------------------------- admin (proprietari)

app.get('/api/admin/stats', requireRole('admin'), (req, res) => {
  const one = (sql, ...p) => Object.values(db.prepare(sql).get(...p))[0] ?? 0;
  const last = db.prepare('SELECT created_at FROM announcements ORDER BY id DESC LIMIT 1').get();
  res.json({
    customers: one('SELECT COUNT(*) FROM customers'),
    withPush: one('SELECT COUNT(DISTINCT customer_id) FROM push_subs'),
    newsAudience: one('SELECT COUNT(DISTINCT p.customer_id) FROM push_subs p JOIN customers c ON c.id = p.customer_id WHERE c.news_opt_in = 1'),
    signups7d: one(`SELECT COUNT(*) FROM customers WHERE created_at > datetime('now', '-7 days')`),
    spent7dCents: one(`SELECT COALESCE(SUM(amount_cents), 0) FROM ledger WHERE kind = 'purchase' AND voided_at IS NULL AND created_at > datetime('now', '-7 days')`),
    points30d: one(`SELECT COALESCE(SUM(points), 0) FROM ledger WHERE kind = 'purchase' AND voided_at IS NULL AND created_at > datetime('now', '-30 days')`),
    redeemed30d: one(`SELECT COUNT(*) FROM events WHERE type = 'redeem' AND created_at > datetime('now', '-30 days')`)
      + one(`SELECT COUNT(*) FROM ledger WHERE kind = 'redeem' AND voided_at IS NULL AND created_at > datetime('now', '-30 days')`),
    pendingRewards: one(`SELECT COUNT(*) FROM rewards WHERE redeemed_at IS NULL AND (expires_at IS NULL OR expires_at > datetime('now'))`),
    lastAnnouncementAt: last?.created_at ?? null,
    announceMinDays: config.announceMinDays,
  });
});

app.get('/api/admin/customers', requireRole('admin'), (req, res) => {
  const q = `%${cleanText(req.query.q, 60)}%`;
  const rows = db.prepare(`
    SELECT c.id, c.name, c.email, c.code, c.token, c.points, c.created_at, c.birth_month, c.birth_day,
           c.news_opt_in, EXISTS (SELECT 1 FROM push_subs p WHERE p.customer_id = c.id) AS has_push
    FROM customers c
    WHERE c.name LIKE ? OR IFNULL(c.email, '') LIKE ? OR c.code LIKE ?
    ORDER BY c.id DESC LIMIT 50`).all(q, q, q);
  res.json(rows.map(({ token, ...r }) => ({ ...r, cardLink: `${config.publicUrl}/card?t=${token}` })));
});

app.get('/api/admin/loyalty', requireRole('admin'), (req, res) => {
  res.json({
    rules: loyaltySettings(),
    catalog: db.prepare('SELECT id, emoji, title, points, active FROM catalog ORDER BY active DESC, points, id').all(),
  });
});

app.put('/api/admin/loyalty/rules', requireRole('admin'), (req, res) => {
  const err = saveLoyaltySettings(req.body || {});
  if (err) return res.status(400).json({ error: err });
  res.json(loyaltySettings());
});

function catalogInput(b) {
  const emoji = cleanText(b?.emoji, 8) || '🎁';
  const title = cleanText(b?.title, 60);
  const points = Number(b?.points);
  if (!title) return { error: 'Scrivi il nome del premio' };
  if (!Number.isInteger(points) || points < 1 || points > 100000) return { error: 'Punti non validi' };
  return { emoji, title, points };
}

app.post('/api/admin/catalog', requireRole('admin'), (req, res) => {
  const v = catalogInput(req.body);
  if (v.error) return res.status(400).json(v);
  db.prepare('INSERT INTO catalog (emoji, title, points) VALUES (?, ?, ?)').run(v.emoji, v.title, v.points);
  res.status(201).json({ ok: true });
});

app.put('/api/admin/catalog/:id', requireRole('admin'), (req, res) => {
  const v = catalogInput(req.body);
  if (v.error) return res.status(400).json(v);
  const r = db.prepare('UPDATE catalog SET emoji = ?, title = ?, points = ?, active = ? WHERE id = ?')
    .run(v.emoji, v.title, v.points, req.body?.active === false ? 0 : 1, Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Premio non trovato' });
  res.json({ ok: true });
});

function staffPinError(pin, exceptId = 0) {
  if (!/^\d{4,8}$/.test(pin)) return 'Il PIN deve avere da 4 a 8 cifre';
  if (safeEqual(pin, config.adminPin) || safeEqual(pin, config.staffPin)) return 'Questo PIN è già usato per altri accessi';
  if (db.prepare('SELECT 1 FROM staff WHERE pin_key = ? AND id <> ?').get(pinKey(pin), exceptId)) return 'PIN già usato da un altro collega';
  return null;
}

app.get('/api/admin/staff', requireRole('admin'), (req, res) => {
  res.json({
    sharedPinActive: activeStaffCount() === 0,
    staff: db.prepare(`SELECT s.id, s.name, s.active, s.created_at,
                         (SELECT COUNT(*) FROM ledger l WHERE l.staff_id = s.id AND l.created_at > datetime('now', '-30 days')) AS ops30d
                       FROM staff s ORDER BY s.active DESC, s.name`).all(),
  });
});

app.post('/api/admin/staff', requireRole('admin'), (req, res) => {
  const name = cleanText(req.body?.name, 40);
  const pin = String(req.body?.pin ?? '');
  if (!name) return res.status(400).json({ error: 'Scrivi il nome' });
  const err = staffPinError(pin);
  if (err) return res.status(400).json({ error: err });
  db.prepare('INSERT INTO staff (name, pin_key) VALUES (?, ?)').run(name, pinKey(pin));
  res.status(201).json({ ok: true });
});

app.put('/api/admin/staff/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const st = db.prepare('SELECT * FROM staff WHERE id = ?').get(id);
  if (!st) return res.status(404).json({ error: 'Persona non trovata' });
  const name = req.body?.name !== undefined ? cleanText(req.body.name, 40) : st.name;
  if (!name) return res.status(400).json({ error: 'Scrivi il nome' });
  let { pin_key: key, gen, active } = st;
  if (req.body?.pin) {
    const err = staffPinError(String(req.body.pin), id);
    if (err) return res.status(400).json({ error: err });
    key = pinKey(String(req.body.pin));
    gen++;
  }
  if (req.body?.active === false && active) { active = 0; gen++; key = `off:${id}:${crypto.randomUUID()}`; }
  if (req.body?.active === true && !active) {
    if (!req.body?.pin) return res.status(400).json({ error: 'Per riattivare serve un nuovo PIN' });
    active = 1;
  }
  db.prepare('UPDATE staff SET name = ?, pin_key = ?, gen = ?, active = ? WHERE id = ?').run(name, key, gen, active, id);
  res.json({ ok: true });
});

app.get('/api/admin/ledger', requireRole('admin'), (req, res) => {
  const rows = db.prepare(`SELECT l.*, c.name AS customer_name, c.code FROM ledger l JOIN customers c ON c.id = l.customer_id
                           WHERE l.kind IN ('purchase', 'redeem', 'adjust') ORDER BY l.id DESC LIMIT 100`).all();
  res.json(rows.map((l) => ({ ...ledgerView([l], { staff: true, lang: req.lang })[0], customerName: l.customer_name, code: l.code, voidedBy: l.voided_by })));
});

app.post('/api/admin/ledger/:id/undo', requireRole('admin'), (req, res) => {
  const r = undoEntry(Number(req.params.id), req.staff.name, { owner: true });
  if (r.error) return res.status(409).json({ error: r.error });
  res.json({ ok: true });
});

// Correzione manuale dei punti di un cliente, con una nota.
app.post('/api/admin/customers/:id/adjust', requireRole('admin'), (req, res) => {
  const points = Number(req.body?.points);
  const note = cleanText(req.body?.note, 80) || 'Correzione';
  if (!Number.isInteger(points) || points === 0 || Math.abs(points) > 100000) return res.status(400).json({ error: 'Punti non validi' });
  const ok = tx(() => {
    const r = db.prepare('UPDATE customers SET points = points + ? WHERE id = ? AND points + ? >= 0').run(points, Number(req.params.id), points);
    if (!r.changes) return false;
    db.prepare(`INSERT INTO ledger (customer_id, kind, points, label, staff_name) VALUES (?, 'adjust', ?, ?, ?)`)
      .run(Number(req.params.id), points, note, req.staff.name);
    return true;
  });
  if (!ok) return res.status(409).json({ error: 'Cliente non trovato o punti insufficienti' });
  if (points > 0) {
    notify(Number(req.params.id), {
      kind: 'gift', url: '/card#premi',
      title: M('Hai ricevuto {points} 🎁', { points: P(points, '1 punto', '{n} punti') }),
      body: M('{note}', { note: C(note) }),
    }).catch(() => {});
  }
  res.json({ ok: true });
});

app.get('/api/admin/announcements', requireRole('admin'), (req, res) => {
  res.json(db.prepare('SELECT * FROM announcements ORDER BY id DESC LIMIT 20').all());
});

// Elimina una novità: sparisce dalle tessere. Resta nello storico (segnata come eliminata) e conta
// ancora per il limite anti-spam, così eliminarla non permette di mandarne subito un'altra.
app.delete('/api/admin/announcements/:id', requireRole('admin'), (req, res) => {
  const r = db.prepare(`UPDATE announcements SET deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL`).run(Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Novità non trovata o già eliminata' });
  res.json({ ok: true });
});

/**
 * Manda una novità a chi ha accettato le novità (e la lascia nella tessera per 30 giorni).
 * Due invii in meno di announceMinDays giorni solo con force. url: dove porta toccandola.
 */
async function sendAnnouncement({ title, body, url = null, force = false }) {
  const recent = db.prepare(`SELECT created_at FROM announcements WHERE created_at > datetime('now', ?) ORDER BY id DESC LIMIT 1`)
    .get(`-${config.announceMinDays} days`);
  if (recent && !force) {
    return {
      status: 429, canForce: true,
      error: M('Avete già mandato una novità negli ultimi {days}. Meglio non esagerare!', { days: P(config.announceMinDays, '1 giorno', '{n} giorni') }),
    };
  }
  const subs = db.prepare(`SELECT p.*, c.lang FROM push_subs p JOIN customers c ON c.id = p.customer_id WHERE c.news_opt_in = 1`).all();
  const { lastInsertRowid: id } = db.prepare('INSERT INTO announcements (title, body, url, recipients) VALUES (?, ?, ?, ?)')
    .run(title, body, url, new Set(subs.map((s) => s.customer_id)).size);
  const delivered = await sendToSubs(subs, { title, body, url: url || '/card#notifiche', tag: `news-${id}` });
  db.prepare('UPDATE announcements SET delivered = ? WHERE id = ?').run(delivered, id);
  return { id, recipients: subs.length, delivered };
}

app.post('/api/admin/announce', requireRole('admin'), async (req, res) => {
  const title = cleanText(req.body?.title, 60);
  const body = cleanText(req.body?.body, 180);
  if (!title || !body) return res.status(400).json({ error: 'Titolo e testo sono obbligatori' });
  const r = await sendAnnouncement({ title, body, force: !!req.body?.force });
  if (r.error) return res.status(r.status).json({ error: r.error, canForce: r.canForce });
  res.json(r);
});

// ---------------------------------------------------------------- menù e giornate speciali

// Foto: arrivano già ridimensionate dal pannello e restano nel database (così sono nel backup).
app.get('/media/:id', (req, res) => {
  const m = db.prepare('SELECT mime, data FROM media WHERE id = ?').get(Number(req.params.id));
  if (!m) return res.status(404).end();
  res.type(m.mime).set('Cache-Control', 'public, max-age=31536000, immutable').send(Buffer.from(m.data));
});

app.post('/api/admin/media', requireRole('admin'), express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '4mb' }), (req, res) => {
  const buf = Buffer.isBuffer(req.body) ? req.body : null;
  const mime = buf && sniffImage(buf);
  if (!mime) return res.status(400).json({ error: 'Foto non valida: servono JPEG, PNG o WebP fino a 4 MB' });
  const { lastInsertRowid: id } = db.prepare('INSERT INTO media (mime, data) VALUES (?, ?)').run(mime, buf);
  res.status(201).json({ id, url: `/media/${id}` });
});

// Menù del giorno per i clienti, servizio per servizio, e le prossime giornate speciali.
app.get('/api/menus', (req, res) => {
  const date = validDate(req.query.date) ? req.query.date : today();
  res.json({ date, today: today(), services: menusForDay(date, req.lang), specials: upcomingSpecials(today(), 60, req.lang) });
});

function menuInput(b) {
  const title = cleanText(b?.title, 60);
  const description = cleanText(b?.description, 300) || null;
  const price = b?.priceCents === null || b?.priceCents === '' || b?.priceCents === undefined ? null : Number(b.priceCents);
  const weekdays = [...new Set(String(b?.weekdays ?? '').split(''))].filter((d) => WEEKDAY_SET.includes(d)).sort().join('');
  const serviceId = b?.serviceId ? Number(b.serviceId) : null;
  if (!title) return { error: 'Scrivi il nome del menù' };
  if (price !== null && (!Number.isInteger(price) || price < 0 || price > 100000)) return { error: 'Prezzo non valido' };
  if (serviceId && !db.prepare('SELECT 1 FROM booking_services WHERE id = ?').get(serviceId)) return { error: 'Servizio non trovato' };
  const items = [];
  for (const it of Array.isArray(b?.items) ? b.items.slice(0, 200) : []) {
    const name = cleanText(it?.name, 80);
    if (!name) continue;
    const p = it?.priceCents === null || it?.priceCents === '' || it?.priceCents === undefined ? null : Number(it.priceCents);
    if (p !== null && (!Number.isInteger(p) || p < 0 || p > 100000)) return { error: M('Prezzo non valido per {name}', { name }) };
    items.push({
      section: cleanText(it?.section, 40) || null, name, description: cleanText(it?.description, 200) || null, priceCents: p,
      translations: cleanTranslations(it?.translations, { section: 40, name: 80, description: 200 }),
    });
  }
  const translations = cleanTranslations(b?.translations, { title: 60, description: 300 });
  return { title, description, price, weekdays, serviceId, items, translations };
}

function saveMenuItems(menuId, items) {
  db.prepare('DELETE FROM menu_items WHERE menu_id = ?').run(menuId);
  const ins = db.prepare('INSERT INTO menu_items (menu_id, section, name, description, price_cents, sort, translations) VALUES (?, ?, ?, ?, ?, ?, ?)');
  items.forEach((it, i) => ins.run(menuId, it.section, it.name, it.description, it.priceCents, i, it.translations));
}

app.get('/api/admin/menus', requireRole('admin'), (req, res) => {
  res.json({
    today: today(),
    menus: db.prepare('SELECT * FROM menus ORDER BY active DESC, id').all().map((m) => menuView(m, { admin: true })),
    services: db.prepare('SELECT id, name FROM booking_services WHERE active = 1 ORDER BY first_time, id').all(),
    specials: db.prepare('SELECT * FROM special_days WHERE date >= ? ORDER BY date, id').all(today()).map((sd) => specialView(sd, { admin: true })),
  });
});

app.post('/api/admin/menus', requireRole('admin'), (req, res) => {
  const v = menuInput(req.body);
  if (v.error) return res.status(400).json(v);
  const id = tx(() => {
    const { lastInsertRowid } = db.prepare('INSERT INTO menus (title, description, price_cents, weekdays, service_id, translations) VALUES (?, ?, ?, ?, ?, ?)')
      .run(v.title, v.description, v.price, v.weekdays, v.serviceId, v.translations);
    saveMenuItems(lastInsertRowid, v.items);
    return lastInsertRowid;
  });
  res.status(201).json(menuView(db.prepare('SELECT * FROM menus WHERE id = ?').get(id), { admin: true }));
});

app.put('/api/admin/menus/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const v = menuInput(req.body);
  if (v.error) return res.status(400).json(v);
  const ok = tx(() => {
    const r = db.prepare('UPDATE menus SET title = ?, description = ?, price_cents = ?, weekdays = ?, service_id = ?, active = ?, translations = ? WHERE id = ?')
      .run(v.title, v.description, v.price, v.weekdays, v.serviceId, req.body?.active === false ? 0 : 1, v.translations, id);
    if (!r.changes) return false;
    saveMenuItems(id, v.items);
    return true;
  });
  if (!ok) return res.status(404).json({ error: 'Menù non trovato' });
  res.json(menuView(db.prepare('SELECT * FROM menus WHERE id = ?').get(id), { admin: true }));
});

app.delete('/api/admin/menus/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const media = db.prepare('SELECT media_id FROM menu_photos WHERE menu_id = ?').all(id).map((p) => p.media_id);
  const r = db.prepare('DELETE FROM menus WHERE id = ?').run(id);
  if (!r.changes) return res.status(404).json({ error: 'Menù non trovato' });
  media.forEach(pruneMedia);
  res.json({ ok: true });
});

app.post('/api/admin/menus/:id/photos', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const mediaId = Number(req.body?.mediaId);
  if (!db.prepare('SELECT 1 FROM menus WHERE id = ?').get(id)) return res.status(404).json({ error: 'Menù non trovato' });
  if (!db.prepare('SELECT 1 FROM media WHERE id = ?').get(mediaId)) return res.status(400).json({ error: 'Foto non trovata' });
  const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM menu_photos WHERE menu_id = ?').get(id).n;
  db.prepare('INSERT INTO menu_photos (menu_id, media_id, sort) VALUES (?, ?, ?)').run(id, mediaId, sort);
  res.status(201).json(menuView(db.prepare('SELECT * FROM menus WHERE id = ?').get(id), { admin: true }));
});

app.delete('/api/admin/menus/:id/photos/:photoId', requireRole('admin'), (req, res) => {
  const p = db.prepare('DELETE FROM menu_photos WHERE id = ? AND menu_id = ? RETURNING media_id').get(Number(req.params.photoId), Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'Foto non trovata' });
  pruneMedia(p.media_id);
  res.json({ ok: true });
});

function specialInput(b) {
  const date = String(b?.date ?? '');
  const serviceId = b?.serviceId ? Number(b.serviceId) : null;
  const title = cleanText(b?.title, 60);
  const description = cleanText(b?.description, 400) || null;
  const menuId = b?.menuId ? Number(b.menuId) : null;
  const mediaId = b?.mediaId ? Number(b.mediaId) : null;
  const capacity = b?.capacity === null || b?.capacity === '' || b?.capacity === undefined ? null : Number(b.capacity);
  if (!validDate(date)) return { error: 'Data non valida' };
  if (date < today()) return { error: 'La data è già passata' };
  if (!title) return { error: 'Scrivi il titolo della giornata' };
  if (serviceId && !db.prepare('SELECT 1 FROM booking_services WHERE id = ?').get(serviceId)) return { error: 'Servizio non trovato' };
  if (menuId && !db.prepare('SELECT 1 FROM menus WHERE id = ?').get(menuId)) return { error: 'Menù non trovato' };
  if (mediaId && !db.prepare('SELECT 1 FROM media WHERE id = ?').get(mediaId)) return { error: 'Foto non trovata' };
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1 || capacity > 2000)) return { error: 'Coperti non validi' };
  const translations = cleanTranslations(b?.translations, { title: 60, description: 400 });
  return { date, serviceId, title, description, menuId, mediaId, capacity, translations };
}

/**
 * La capienza di una giornata speciale è una riga delle chiusure/capienze del giorno, che si crea,
 * si aggiorna o si toglie insieme alla giornata. Così si può anche aprire una sera di solito chiusa.
 */
function syncSpecialCapacity(specialId, v) {
  const sd = db.prepare('SELECT closure_id FROM special_days WHERE id = ?').get(specialId);
  if (sd.closure_id) db.prepare('DELETE FROM booking_closures WHERE id = ?').run(sd.closure_id);
  let closureId = null;
  if (v.capacity !== null) {
    db.prepare('DELETE FROM booking_closures WHERE date = ? AND service_id IS ?').run(v.date, v.serviceId);
    closureId = db.prepare('INSERT INTO booking_closures (date, service_id, capacity, note) VALUES (?, ?, ?, ?)')
      .run(v.date, v.serviceId, v.capacity, v.title).lastInsertRowid;
  }
  db.prepare('UPDATE special_days SET closure_id = ? WHERE id = ?').run(closureId, specialId);
}

app.post('/api/admin/specials', requireRole('admin'), (req, res) => {
  const v = specialInput(req.body);
  if (v.error) return res.status(400).json(v);
  const id = tx(() => {
    const { lastInsertRowid } = db.prepare(`INSERT INTO special_days (date, service_id, title, description, menu_id, media_id, translations)
                                            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(v.date, v.serviceId, v.title, v.description, v.menuId, v.mediaId, v.translations);
    syncSpecialCapacity(lastInsertRowid, v);
    return lastInsertRowid;
  });
  res.status(201).json(specialView(db.prepare('SELECT * FROM special_days WHERE id = ?').get(id), { admin: true }));
});

app.put('/api/admin/specials/:id', requireRole('admin'), (req, res) => {
  const id = Number(req.params.id);
  const v = specialInput(req.body);
  if (v.error) return res.status(400).json(v);
  const old = db.prepare('SELECT * FROM special_days WHERE id = ?').get(id);
  if (!old) return res.status(404).json({ error: 'Giornata non trovata' });
  tx(() => {
    db.prepare('UPDATE special_days SET date = ?, service_id = ?, title = ?, description = ?, menu_id = ?, media_id = ?, translations = ? WHERE id = ?')
      .run(v.date, v.serviceId, v.title, v.description, v.menuId, v.mediaId, v.translations, id);
    syncSpecialCapacity(id, v);
  });
  if (old.media_id !== v.mediaId) pruneMedia(old.media_id);
  res.json(specialView(db.prepare('SELECT * FROM special_days WHERE id = ?').get(id), { admin: true }));
});

app.delete('/api/admin/specials/:id', requireRole('admin'), (req, res) => {
  const sd = db.prepare('SELECT * FROM special_days WHERE id = ?').get(Number(req.params.id));
  if (!sd) return res.status(404).json({ error: 'Giornata non trovata' });
  tx(() => {
    if (sd.closure_id) db.prepare('DELETE FROM booking_closures WHERE id = ?').run(sd.closure_id);
    db.prepare('DELETE FROM special_days WHERE id = ?').run(sd.id);
  });
  pruneMedia(sd.media_id);
  res.json({ ok: true });
});

// Annuncia la giornata speciale: toccando la notifica si apre la prenotazione proprio di quel giorno.
app.post('/api/admin/specials/:id/announce', requireRole('admin'), async (req, res) => {
  const sd = db.prepare('SELECT * FROM special_days WHERE id = ?').get(Number(req.params.id));
  if (!sd) return res.status(404).json({ error: 'Giornata non trovata' });
  const title = cleanText(req.body?.title, 60) || sd.title;
  // Il testo automatico si traduce per ogni cliente; la descrizione resta come l'hanno scritta i proprietari.
  const body = cleanText(req.body?.body, 180)
    || (sd.description ? M('{day}: {text}. Prenota il tuo tavolo!', { day: D(sd.date), text: sd.description.slice(0, 140) }) : M('{day}. Prenota il tuo tavolo!', { day: D(sd.date) }));
  const url = `/prenota?d=${sd.date}${sd.service_id ? `&s=${sd.service_id}` : ''}`;
  const r = await sendAnnouncement({ title, body, url, force: !!req.body?.force });
  if (r.error) return res.status(r.status).json({ error: r.error, canForce: r.canForce });
  db.prepare(`UPDATE special_days SET announced_at = datetime('now') WHERE id = ?`).run(sd.id);
  res.json(r);
});

// ---------------------------------------------------------------- prenotazioni: clienti

const cleanPhone = (v) => cleanText(v, 30).replace(/[^\d+ ]/g, '').trim();
const enoughDigits = (phone) => (phone.match(/\d/g) || []).length >= 6;

function bookingInput(b) {
  return {
    date: String(b?.date ?? ''),
    serviceId: Number(b?.serviceId),
    time: String(b?.time ?? ''),
    party: Number(b?.party),
    name: cleanText(b?.name, 60),
    phone: cleanPhone(b?.phone),
    email: cleanText(b?.email, 120).toLowerCase() || null,
    notes: cleanText(b?.notes, 300) || null,
  };
}

const clampParty = (v) => Math.min(Math.max(Number.parseInt(v, 10) || 2, 1), bookingSettings().maxPartyOnline);

app.get('/api/booking/info', (req, res) => res.json(bookingInfo()));

app.get('/api/booking/calendar', (req, res) => {
  const from = String(req.query.from || '');
  if (!validDate(from)) return res.status(400).json({ error: 'Data non valida' });
  const days = Math.min(Math.max(Number.parseInt(req.query.days, 10) || 42, 1), 42);
  res.json(publicCalendar(from, days, clampParty(req.query.party)));
});

app.get('/api/booking/day', (req, res) => {
  const date = String(req.query.date || '');
  if (!validDate(date)) return res.status(400).json({ error: 'Data non valida' });
  res.json(publicDay(date, clampParty(req.query.party)));
});

// Richiesta di prenotazione: occupa subito i posti, ma vale solo dopo la conferma dello staff.
const bookingsByIp = makeLimiter(8, 60 * 60_000);
const MAX_PENDING_PER_PHONE = 3;

app.post('/api/booking', (req, res) => {
  const b = req.body || {};
  const input = bookingInput(b);
  const cardToken = req.get('x-card-token');
  const customer = cardToken ? db.prepare('SELECT id FROM customers WHERE token = ?').get(cardToken) : null;

  if (bookingsByIp.blocked(ipKey(req))) return res.status(429).json({ error: 'Troppe richieste da questa rete, riprova più tardi' });
  if (!input.name) return res.status(400).json({ error: 'Scrivi il tuo nome' });
  if (!enoughDigits(input.phone)) return res.status(400).json({ error: 'Lasciaci un numero di telefono: ci serve se dobbiamo avvisarti' });
  if (input.email && !validEmail(input.email)) return res.status(400).json({ error: 'Email non valida' });
  if (!customer && !b.privacy) return res.status(400).json({ error: "Serve l'accettazione dell'informativa privacy" });
  const pending = db.prepare(`SELECT COUNT(*) AS n FROM bookings WHERE phone = ? AND status = 'pending' AND date >= ?`).get(input.phone, today()).n;
  if (pending >= MAX_PENDING_PER_PHONE) {
    return res.status(429).json({ error: M('Hai già {n} richieste in attesa: aspetta la nostra risposta', { n: pending }) });
  }
  bookingsByIp.hit(ipKey(req));

  const token = generateToken();
  const r = tx(() => {
    const err = checkBooking(input, { online: true });
    if (err) return err;
    const { lastInsertRowid: id } = db.prepare(`
      INSERT INTO bookings (token, date, service_id, time, party, name, phone, email, notes, status, source, customer_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'online', ?)`)
      .run(token, input.date, input.serviceId, input.time, input.party, input.name, input.phone, input.email, input.notes, customer?.id ?? null);
    logBooking(id, 'request', null, 'Cliente'); // "Cliente", "Bancone", "Proprietari": li traduce la pagina
    return { id };
  });
  if (r.error) return res.status(409).json({ error: r.error });
  const booking = db.prepare('SELECT * FROM bookings WHERE id = ?').get(r.id);
  notifyStaff(booking, 'request');
  if (customer) {
    notify(customer.id, {
      kind: 'booking', push: false, url: '/card#tavolo',
      title: M('Richiesta di prenotazione inviata 📅'),
      body: M('{day} alle {time}, {people}. Ti avvisiamo appena la confermiamo.', { day: D(booking.date), time: booking.time, people: partyLabel(booking.party) }),
    }).catch(() => {});
  }
  res.status(201).json(publicBookingView(booking));
});

// Le prenotazioni del cliente: quelle dei link salvati sul telefono e quelle legate alla tessera.
app.get('/api/booking/mine', (req, res) => {
  const tokens = String(req.query.t || '').split(',').filter((t) => /^[\w-]{20,64}$/.test(t)).slice(0, 20);
  const cardToken = req.get('x-card-token');
  const customer = cardToken ? db.prepare('SELECT id FROM customers WHERE token = ?').get(cardToken) : null;
  const rows = db.prepare(`SELECT * FROM bookings
                           WHERE (token IN (SELECT value FROM json_each(?)) OR customer_id = ?) AND date >= ?
                           ORDER BY date, time LIMIT 20`).all(JSON.stringify(tokens), customer?.id ?? -1, addDays(today(), -1));
  res.json(rows.map(publicBookingView));
});

// File .ics per aggiungere la prenotazione al calendario di iPhone (o Outlook). Il token è quello del link del cliente.
app.get('/api/booking/:token/calendar.ics', (req, res) => {
  const b = db.prepare('SELECT * FROM bookings WHERE token = ?').get(String(req.params.token));
  if (!b) return res.status(404).json({ error: 'Prenotazione non trovata' });
  res.type('text/calendar; charset=utf-8')
    .set('Content-Disposition', 'inline; filename="prenotazione.ics"')
    .set('Cache-Control', 'no-store')
    .send(bookingIcs(b, { businessName: config.businessName, publicUrl: config.publicUrl, lang: req.lang }));
});

app.post('/api/booking/:token/cancel', (req, res) => {
  const b = db.prepare('SELECT * FROM bookings WHERE token = ?').get(String(req.params.token));
  if (!b) return res.status(404).json({ error: 'Prenotazione non trovata' });
  if (!publicBookingView(b).canCancel) return res.status(409).json({ error: 'Questa prenotazione non si può più disdire online: chiamaci' });
  db.prepare(`UPDATE bookings SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?`).run(b.id);
  logBooking(b.id, 'status', M('disdetta dal cliente'), 'Cliente');
  notifyStaff(b, 'cancelled');
  res.json(publicBookingView(db.prepare('SELECT * FROM bookings WHERE id = ?').get(b.id)));
});

// ---------------------------------------------------------------- prenotazioni: staff (libro)

/** Avvisa i telefoni dello staff di una nuova richiesta online o di una disdetta del cliente. */
function notifyStaff(b, what) {
  const service = db.prepare('SELECT name FROM booking_services WHERE id = ?').get(b.service_id)?.name ?? '';
  const when = M('{day}, {service} alle {time}', { day: D(b.date), service: C(service), time: b.time }) + (b.notes ? ` · ${b.notes}` : '');
  const [title, body] = what === 'request'
    ? [M('📅 Nuova richiesta: {name}, {people}', { name: b.name, people: partyLabel(b.party) }), when + '. ' + M('Tocca per confermare.')]
    : [M('Disdetta: {name}, {people}', { name: b.name, people: partyLabel(b.party) }), when + '. ' + M('I posti sono di nuovo liberi.')];
  sendToStaff({ title, body, url: `/libro?d=${b.date}`, tag: `booking-${b.id}` }).catch(() => {});
}

app.post('/api/staff/push', requireRole('staff'), (req, res) => {
  const { endpoint, keys } = req.body || {};
  if (typeof endpoint !== 'string' || !endpoint.startsWith('https://') || !keys?.p256dh || !keys?.auth) {
    return res.status(400).json({ error: 'Iscrizione push non valida' });
  }
  const gen = req.staff.id ? db.prepare('SELECT gen FROM staff WHERE id = ?').get(req.staff.id)?.gen ?? 0 : 0;
  db.prepare(`INSERT INTO staff_push_subs (role, staff_id, gen, endpoint, p256dh, auth, lang) VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(endpoint) DO UPDATE SET role = excluded.role, staff_id = excluded.staff_id, gen = excluded.gen,
                p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang`)
    .run(req.role, req.staff.id, gen, endpoint, String(keys.p256dh), String(keys.auth), req.lang);
  res.json({ ok: true });
});

app.get('/api/staff/push', requireRole('staff'), (req, res) => {
  const endpoint = String(req.query.endpoint || '');
  res.json({ active: !!db.prepare('SELECT 1 FROM staff_push_subs WHERE endpoint = ?').get(endpoint) });
});

app.delete('/api/staff/push', requireRole('staff'), (req, res) => {
  db.prepare('DELETE FROM staff_push_subs WHERE endpoint = ?').run(String(req.body?.endpoint || ''));
  res.json({ ok: true });
});

app.post('/api/staff/push/test', requireRole('staff'), async (req, res) => {
  const sub = db.prepare('SELECT * FROM staff_push_subs WHERE endpoint = ?').get(String(req.body?.endpoint || ''));
  if (!sub) return res.status(404).json({ error: 'Notifiche non attive su questo telefono' });
  const sent = await sendToSubs([sub], {
    title: M('Notifiche del libro attive 🔔'), body: M('Ti avvisiamo qui quando arriva una richiesta di prenotazione.'), url: '/libro', tag: 'libro-test',
  }, 'staff_push_subs');
  res.json({ sent });
});

// Nello storico delle prenotazioni si salvano marcati (i18n.js): ognuno lo legge nella sua lingua.
const STATUS_LABELS = {
  pending: M('in attesa'), confirmed: M('confermata'), arrived: M('arrivati'), noshow: M('non si sono presentati'),
  cancelled: M('disdetta'), rejected: M('rifiutata'),
};
const partyLabel = (n) => P(n, '1 persona', '{n} persone');
const bookingById = (id) => db.prepare('SELECT * FROM bookings WHERE id = ?').get(id);

/** Avvisa il cliente (se la prenotazione è legata a una tessera) di conferme, rifiuti e cambi. */
function notifyBooking(b, what, reason = '') {
  if (!b.customer_id) return;
  const v = { day: D(b.date), time: b.time, people: partyLabel(b.party) };
  const why = reason ? ' ' + reason : '';
  const msg = {
    confirmed: [M('Prenotazione confermata ✅'), M('Vi aspettiamo {day} alle {time}, {people}. A presto!', v)],
    rejected: [M('Prenotazione non disponibile'),
      M('Ci dispiace, {day} alle {time} non riusciamo ad accogliervi.', v) + why + ' ' + M('Chiamaci per trovare un altro orario.')],
    cancelled: [M('Prenotazione annullata'), M('La prenotazione di {day} alle {time} è stata annullata.', v) + why],
    changed: [M('Prenotazione modificata 📅'), M('Ora è {day} alle {time}, {people}.', v)],
  }[what];
  if (msg) notify(b.customer_id, { kind: 'booking', url: '/card#tavolo', title: msg[0], body: msg[1] }).catch(() => {});
}

app.get('/api/staff/bookings', requireRole('staff'), (req, res) => {
  const from = validDate(req.query.from) ? req.query.from : today();
  const days = Math.min(Math.max(Number.parseInt(req.query.days, 10) || 1, 1), 31);
  const to = addDays(from, days - 1);
  const services = allServices();
  const bookings = db.prepare('SELECT * FROM bookings WHERE date BETWEEN ? AND ? ORDER BY date, time, id').all(from, to);
  const specials = db.prepare('SELECT date, service_id, title FROM special_days WHERE date BETWEEN ? AND ?').all(from, to);
  const plans = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    // I servizi disattivati compaiono solo se quel giorno hanno ancora prenotazioni.
    const svcs = dayPlan(date, { services }).filter((s) => s.active || bookings.some((b) => b.date === date && b.service_id === s.id));
    const special = specials.filter((x) => x.date === date).map((x) => ({ serviceId: x.service_id, title: x.title }));
    plans.push({ date, services: svcs.map(({ byTime, ...s }) => s), specials: special });
  }
  res.json({
    today: today(),
    from, to, plans,
    bookings: bookings.map(bookingView),
    pending: db.prepare(`SELECT * FROM bookings WHERE status = 'pending' AND date >= ? ORDER BY date, time`).all(today()).map(bookingView),
    toCall: toCall().map(bookingView),
    callDaysBefore: bookingSettings().callDaysBefore,
    services: services.map((s) => ({ id: s.id, name: s.name, active: !!s.active, times: serviceTimes(s) })),
    tables: db.prepare('SELECT id, name, seats FROM booking_tables WHERE active = 1 ORDER BY id').all(),
  });
});

/**
 * Prenotazioni online da confermare con una telefonata: da callDaysBefore giorni prima fino al giorno stesso,
 * finché qualcuno non le conferma a voce (chi non risponde resta in lista).
 */
function toCall() {
  const days = bookingSettings().callDaysBefore;
  if (!days) return [];
  return db.prepare(`SELECT * FROM bookings
                     WHERE source = 'online' AND status IN ('pending', 'confirmed') AND called_at IS NULL AND phone IS NOT NULL
                       AND date BETWEEN ? AND ? ORDER BY date, time`).all(today(), addDays(today(), days));
}

// Esito della telefonata di conferma.
app.post('/api/staff/bookings/:id/call', requireRole('staff'), (req, res) => {
  const id = Number(req.params.id);
  const outcome = String(req.body?.outcome || '');
  if (!['confirmed', 'noanswer'].includes(outcome)) return res.status(400).json({ error: 'Esito non valido' });
  const old = bookingById(id);
  if (!old) return res.status(404).json({ error: 'Prenotazione non trovata' });
  if (!ACTIVE.includes(old.status)) return res.status(409).json({ error: 'La prenotazione non è più valida' });
  if (outcome === 'noanswer') {
    db.prepare(`UPDATE bookings SET call_attempts = call_attempts + 1, last_call_at = datetime('now') WHERE id = ?`).run(id);
    logBooking(id, 'call', M('non risponde (tentativo {n})', { n: old.call_attempts + 1 }), req.staff.name);
  } else {
    db.prepare(`UPDATE bookings SET called_at = datetime('now'), last_call_at = datetime('now'),
                status = CASE WHEN status = 'pending' THEN 'confirmed' ELSE status END, updated_at = datetime('now') WHERE id = ?`).run(id);
    logBooking(id, 'call', old.status === 'pending' ? M('confermata al telefono (era in attesa)') : M('confermata al telefono'), req.staff.name);
    if (old.status === 'pending') notifyBooking(bookingById(id), 'confirmed');
  }
  res.json(bookingView(bookingById(id)));
});

app.get('/api/staff/bookings/pending', requireRole('staff'), (req, res) => {
  res.json({ count: db.prepare(`SELECT COUNT(*) AS n FROM bookings WHERE status = 'pending' AND date >= ?`).get(today()).n });
});

app.get('/api/staff/bookings/search', requireRole('staff'), (req, res) => {
  const q = cleanText(req.query.q, 60);
  if (q.length < 2) return res.json([]);
  const like = `%${q}%`;
  const digits = q.replace(/\D/g, '');
  const rows = db.prepare(`SELECT * FROM bookings
                           WHERE (name LIKE ? OR (? <> '' AND REPLACE(REPLACE(phone, ' ', ''), '+', '') LIKE ?)) AND date >= ?
                           ORDER BY date DESC, time DESC LIMIT 50`).all(like, digits, `%${digits}%`, addDays(today(), -90));
  res.json(rows.map(bookingView));
});

app.get('/api/staff/bookings/:id', requireRole('staff'), (req, res) => {
  const b = bookingById(Number(req.params.id));
  if (!b) return res.status(404).json({ error: 'Prenotazione non trovata' });
  const log = db.prepare('SELECT action, detail, by_name, created_at FROM booking_log WHERE booking_id = ? ORDER BY id').all(b.id);
  res.json({ ...bookingView(b), log: log.map((l) => ({ action: l.action, detail: render(l.detail, req.lang), by: l.by_name, at: l.created_at })) });
});

/** Dati di una prenotazione scritta dallo staff: anche qui il telefono è obbligatorio, serve per richiamare. */
function staffBookingInput(b) {
  const v = { ...bookingInput(b), table: cleanText(b?.table, 30) || null };
  if (!v.name) return { error: 'Scrivi il nome' };
  if (!enoughDigits(v.phone)) return { error: 'Serve il numero di telefono' };
  if (v.email && !validEmail(v.email)) return { error: 'Email non valida' };
  return v;
}

app.post('/api/staff/bookings', requireRole('staff'), (req, res) => {
  const v = staffBookingInput(req.body);
  if (v.error) return res.status(400).json(v);
  const status = req.body?.status === 'pending' ? 'pending' : 'confirmed';
  const r = tx(() => {
    const chk = checkBooking(v, { online: false });
    if (chk?.error) return chk;
    if (chk?.warning && !req.body?.force) return { warning: chk.warning };
    const { lastInsertRowid: id } = db.prepare(`
      INSERT INTO bookings (token, date, service_id, time, party, name, phone, email, notes, table_name, status, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'staff')`)
      .run(generateToken(), v.date, v.serviceId, v.time, v.party, v.name, v.phone || null, v.email, v.notes, v.table, status);
    logBooking(id, 'create', chk?.warning ? M('oltre i limiti: {w}', { w: { m: chk.warning } }) : null, req.staff.name);
    return { id };
  });
  if (r.error) return res.status(400).json({ error: r.error });
  if (r.warning) return res.status(409).json({ error: M('{w}. Inserire lo stesso?', { w: { m: r.warning } }), needsConfirm: true });
  res.status(201).json(bookingView(bookingById(r.id)));
});

const FIELD_LABELS = {
  date: M('data'), service_id: M('servizio'), time: M('ora'), party: M('persone'), name: M('nome'), phone: M('telefono'),
  email: M('email'), notes: M('note'), table_name: M('tavolo'),
};

app.put('/api/staff/bookings/:id', requireRole('staff'), (req, res) => {
  const id = Number(req.params.id);
  const v = staffBookingInput(req.body);
  if (v.error) return res.status(400).json(v);
  const r = tx(() => {
    const old = bookingById(id);
    if (!old) return { error: 'Prenotazione non trovata', status: 404 };
    const next = {
      date: v.date, service_id: v.serviceId, time: v.time, party: v.party, name: v.name,
      phone: v.phone || null, email: v.email, notes: v.notes, table_name: v.table,
    };
    const changed = Object.keys(next).filter((k) => String(next[k] ?? '') !== String(old[k] ?? ''));
    if (!changed.length) return { id };
    const moves = ['date', 'service_id', 'time', 'party'].some((k) => changed.includes(k));
    let warning = null;
    if (moves && ACTIVE.includes(old.status)) {
      const chk = worseningWarning(checkBooking(v, { online: false, excludeId: id }), old, v);
      if (chk?.error) return chk;
      if (chk?.warning && !req.body?.force) return { warning: chk.warning };
      warning = chk?.warning;
    }
    db.prepare(`UPDATE bookings SET date = ?, service_id = ?, time = ?, party = ?, name = ?, phone = ?, email = ?, notes = ?,
                table_name = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(next.date, next.service_id, next.time, next.party, next.name, next.phone, next.email, next.notes, next.table_name, id);
    const services = Object.fromEntries(allServices().map((s) => [s.id, s.name]));
    const show = (k, val) => (k === 'service_id' ? (services[val] ? M('{s}', { s: C(services[val]) }) : null) : val) ?? '—';
    const detail = changed.map((k) => `${FIELD_LABELS[k]}: ${show(k, old[k])} → ${show(k, next[k])}`).join(', ');
    logBooking(id, 'edit', warning ? `${detail} (${M('oltre i limiti: {w}', { w: { m: warning } })})` : detail, req.staff.name);
    return { id, notifyChange: moves && ['pending', 'confirmed'].includes(old.status) };
  });
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  if (r.warning) return res.status(409).json({ error: M('{w}. Salvare lo stesso?', { w: { m: r.warning } }), needsConfirm: true });
  const b = bookingById(id);
  if (r.notifyChange && b.status === 'confirmed') notifyBooking(b, 'changed');
  res.json(bookingView(b));
});

app.post('/api/staff/bookings/:id/status', requireRole('staff'), (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body?.status || '');
  const reason = cleanText(req.body?.reason, 160);
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Stato non valido' });
  const r = tx(() => {
    const old = bookingById(id);
    if (!old) return { error: 'Prenotazione non trovata', status: 404 };
    if (old.status === status) return { old };
    // Una prenotazione disdetta o rifiutata che torna valida deve rientrare nei posti.
    let warning = null;
    if (ACTIVE.includes(status) && !ACTIVE.includes(old.status)) {
      const chk = checkBooking({ date: old.date, serviceId: old.service_id, time: old.time, party: old.party }, { online: false, excludeId: id });
      if (chk?.error) return chk;
      if (chk?.warning && !req.body?.force) return { warning: chk.warning };
      warning = chk?.warning;
    }
    db.prepare(`UPDATE bookings SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, id);
    const detail = [`${STATUS_LABELS[old.status]} → ${STATUS_LABELS[status]}`, reason, warning && M('oltre i limiti: {w}', { w: { m: warning } })].filter(Boolean).join(' · ');
    logBooking(id, 'status', detail, req.staff.name);
    return { old };
  });
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  if (r.warning) return res.status(409).json({ error: M('{w}. Rimetterla lo stesso?', { w: { m: r.warning } }), needsConfirm: true });
  const b = bookingById(id);
  if (r.old.status !== status) {
    if (status === 'confirmed' && r.old.status === 'pending') notifyBooking(b, 'confirmed');
    if (status === 'rejected') notifyBooking(b, 'rejected', reason);
    if (status === 'cancelled') notifyBooking(b, 'cancelled', reason);
  }
  res.json(bookingView(b));
});

// ---------------------------------------------------------------- prenotazioni: admin

const WEEKDAY_SET = '0123456';

function serviceInput(b) {
  const name = cleanText(b?.name, 30);
  const weekdays = [...new Set(String(b?.weekdays ?? '').split(''))].filter((d) => WEEKDAY_SET.includes(d)).sort().join('');
  const firstTime = String(b?.firstTime ?? '');
  const lastTime = String(b?.lastTime ?? '');
  const step = Number(b?.stepMinutes);
  const capacity = Number(b?.capacity);
  const slotCapacity = Number(b?.slotCapacity ?? 0);
  if (!name) return { error: 'Scrivi il nome del servizio' };
  if (!validTime(firstTime) || !validTime(lastTime)) return { error: 'Orari non validi' };
  if (lastTime < firstTime) return { error: "L'ultimo arrivo non può essere prima del primo" };
  if (!Number.isInteger(step) || step < 5 || step > 240) return { error: 'Intervallo tra gli arrivi non valido (5-240 minuti)' };
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 2000) return { error: 'Coperti non validi' };
  if (!Number.isInteger(slotCapacity) || slotCapacity < 0 || slotCapacity > 2000) return { error: 'Coperti per orario non validi' };
  return { name, weekdays, firstTime, lastTime, step, capacity, slotCapacity };
}

const serviceAdminView = (s) => ({
  id: s.id, name: s.name, weekdays: s.weekdays, firstTime: s.first_time, lastTime: s.last_time,
  stepMinutes: s.step_minutes, capacity: s.capacity, slotCapacity: s.slot_capacity, active: !!s.active,
});

app.get('/api/admin/booking', requireRole('admin'), (req, res) => {
  res.json({
    rules: bookingSettings(),
    today: today(),
    services: allServices().map(serviceAdminView),
    closures: db.prepare('SELECT id, date, service_id AS serviceId, capacity, note FROM booking_closures WHERE date >= ? ORDER BY date, id').all(today()),
    tables: db.prepare('SELECT id, name, seats, active FROM booking_tables ORDER BY active DESC, id').all(),
  });
});

app.put('/api/admin/booking/rules', requireRole('admin'), (req, res) => {
  const err = saveBookingSettings(req.body || {});
  if (err) return res.status(400).json({ error: err });
  res.json(bookingSettings());
});

app.post('/api/admin/booking/services', requireRole('admin'), (req, res) => {
  const v = serviceInput(req.body);
  if (v.error) return res.status(400).json(v);
  db.prepare(`INSERT INTO booking_services (name, weekdays, first_time, last_time, step_minutes, capacity, slot_capacity)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(v.name, v.weekdays, v.firstTime, v.lastTime, v.step, v.capacity, v.slotCapacity);
  res.status(201).json({ ok: true });
});

app.put('/api/admin/booking/services/:id', requireRole('admin'), (req, res) => {
  const v = serviceInput(req.body);
  if (v.error) return res.status(400).json(v);
  const r = db.prepare(`UPDATE booking_services SET name = ?, weekdays = ?, first_time = ?, last_time = ?, step_minutes = ?,
                        capacity = ?, slot_capacity = ?, active = ? WHERE id = ?`)
    .run(v.name, v.weekdays, v.firstTime, v.lastTime, v.step, v.capacity, v.slotCapacity, req.body?.active === false ? 0 : 1, Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Servizio non trovato' });
  res.json({ ok: true });
});

app.post('/api/admin/booking/closures', requireRole('admin'), (req, res) => {
  const date = String(req.body?.date ?? '');
  const serviceId = req.body?.serviceId ? Number(req.body.serviceId) : null;
  const capacity = req.body?.closed === false ? Number(req.body?.capacity) : null;
  const note = cleanText(req.body?.note, 80) || null;
  if (!validDate(date)) return res.status(400).json({ error: 'Data non valida' });
  if (date < today()) return res.status(400).json({ error: 'La data è già passata' });
  if (serviceId && !db.prepare('SELECT 1 FROM booking_services WHERE id = ?').get(serviceId)) return res.status(400).json({ error: 'Servizio non trovato' });
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1 || capacity > 2000)) return res.status(400).json({ error: 'Coperti non validi' });
  db.prepare('DELETE FROM booking_closures WHERE date = ? AND service_id IS ?').run(date, serviceId);
  db.prepare('INSERT INTO booking_closures (date, service_id, capacity, note) VALUES (?, ?, ?, ?)').run(date, serviceId, capacity, note);
  // Chi aveva già prenotato quel giorno va avvisato: lo dice il pannello.
  const existing = db.prepare(`SELECT COUNT(*) AS n FROM bookings WHERE date = ? AND status IN ('pending', 'confirmed')
                               AND (? IS NULL OR service_id = ?)`).get(date, serviceId, serviceId).n;
  res.status(201).json({ ok: true, existing });
});

app.delete('/api/admin/booking/closures/:id', requireRole('admin'), (req, res) => {
  const r = db.prepare('DELETE FROM booking_closures WHERE id = ?').run(Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Giorno non trovato' });
  res.json({ ok: true });
});

function tableInput(b) {
  const name = cleanText(b?.name, 30);
  const seats = Number(b?.seats);
  if (!name) return { error: 'Scrivi il nome del tavolo' };
  if (!Number.isInteger(seats) || seats < 1 || seats > 100) return { error: 'Posti non validi' };
  return { name, seats };
}

app.post('/api/admin/booking/tables', requireRole('admin'), (req, res) => {
  const v = tableInput(req.body);
  if (v.error) return res.status(400).json(v);
  db.prepare('INSERT INTO booking_tables (name, seats) VALUES (?, ?)').run(v.name, v.seats);
  res.status(201).json({ ok: true });
});

app.put('/api/admin/booking/tables/:id', requireRole('admin'), (req, res) => {
  const v = tableInput(req.body);
  if (v.error) return res.status(400).json(v);
  const r = db.prepare('UPDATE booking_tables SET name = ?, seats = ?, active = ? WHERE id = ?')
    .run(v.name, v.seats, req.body?.active === false ? 0 : 1, Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Tavolo non trovato' });
  res.json({ ok: true });
});

// ---------------------------------------------------------------- statici

// Il manuale d'uso, letto da /guida: docs/MANUALE.md in italiano, docs/MANUALE.<lingua>.md nelle altre lingue.
app.get('/guida.md', (req, res) => {
  const translated = req.lang !== 'it' && path.join(__dirname, `docs/MANUALE.${req.lang}.md`);
  const file = translated && fs.existsSync(translated) ? translated : path.join(__dirname, 'docs/MANUALE.md');
  res.type('text/markdown; charset=utf-8').set('Vary', 'x-lang, accept-language').sendFile(file);
});
app.get('/vendor/jsQR.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules/jsqr/dist/jsQR.js')));
app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  setHeaders(res, file) {
    if (file.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.use('/api', (req, res) => res.status(404).json({ error: 'Non trovato' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Errore interno' });
});

app.listen(config.port, () => {
  console.log(`☕ ${config.businessName} wallet su ${config.publicUrl} (porta ${config.port})`);
  startScheduler();
});
