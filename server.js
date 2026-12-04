import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { config } from './src/config.js';
import { db, tx, getSetting, setSetting, addReward, logEvent, activeRewards } from './src/db.js';
import { initPush, getPublicKey, sendToCustomer, sendToSubs } from './src/push.js';
import { startScheduler } from './src/birthday.js';
import {
  generateCode, generateToken, normalizeCode, nowInTz, REWARD_LABELS, firstName, safeEqual, hashPassword, verifyPassword,
} from './src/util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));

initPush();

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

function readRole(req) {
  const raw = parseCookies(req).pw_sess;
  if (!raw) return null;
  const [role, exp, sig] = raw.split('.');
  if (!sig || !SESSION_DAYS[role] || Number(exp) < Date.now()) return null;
  return safeEqual(sig, sign(`${role}.${exp}`)) ? role : null;
}

function setSession(res, role) {
  const maxAge = SESSION_DAYS[role] * 86400;
  const exp = Date.now() + maxAge * 1000;
  const value = `${role}.${exp}.${sign(`${role}.${exp}`)}`;
  res.setHeader('Set-Cookie', `pw_sess=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secureCookie}`);
}

const requireRole = (...roles) => (req, res, next) => {
  const role = readRole(req);
  if (role && (roles.includes(role) || role === 'admin')) { req.role = role; return next(); }
  res.status(401).json({ error: 'Accesso richiesto' });
};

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
function loginHandler(role, pin) {
  return (req, res) => {
    const key = ipKey(req);
    if (pinFailsByIp.blocked(key) || pinFailsByRole.blocked(role)) {
      return res.status(429).json({ error: 'Troppi tentativi, riprova tra qualche minuto' });
    }
    if (!safeEqual(String(req.body?.pin ?? ''), pin)) {
      pinFailsByIp.hit(key);
      pinFailsByRole.hit(role);
      return res.status(401).json({ error: 'PIN errato' });
    }
    pinFailsByIp.reset(key);
    setSession(res, role);
    res.json({ ok: true, role });
  };
}

app.post('/api/staff/login', loginHandler('staff', config.staffPin));
app.post('/api/admin/login', loginHandler('admin', config.adminPin));
app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', `pw_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookie}`);
  res.json({ ok: true });
});
app.get('/api/session', (req, res) => res.json({ role: readRole(req) }));

// ---------------------------------------------------------------- pubblico

app.get('/api/config', (req, res) => {
  res.json({ businessName: config.businessName, stampsForReward: config.stampsForReward });
});

app.get('/api/vapid', (req, res) => res.json({ publicKey: getPublicKey() }));

// Manifest dinamico: l'app installata riapre sempre la tessera di quel cliente.
app.get('/manifest.webmanifest', (req, res) => {
  const t = typeof req.query.t === 'string' && /^[\w-]{20,64}$/.test(req.query.t) ? req.query.t : null;
  res.type('application/manifest+json').json({
    name: `${config.businessName} — Tessera caffè`,
    short_name: config.businessName,
    start_url: t ? `/card?t=${t}` : '/',
    scope: '/',
    display: 'standalone',
    background_color: '#f6efe6',
    theme_color: '#5a3320',
    lang: 'it',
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
  if (password.length < MIN_PASSWORD) return `La password deve avere almeno ${MIN_PASSWORD} caratteri`;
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
      INSERT INTO customers (token, code, name, email, password_hash, birth_month, birth_day, news_opt_in)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(token, code, name, email, password ? hashPassword(password) : null, month, day, b.newsOptIn ? 1 : 0);
    logEvent(id, 'signup');
    addReward(id, 'welcome', config.welcomeRewardDays);
    return { id, code };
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
  req.customer = c;
  next();
}

const formatReward = (r) => ({ id: r.id, kind: r.kind, label: REWARD_LABELS[r.kind] || 'Caffè omaggio', expiresAt: r.expires_at });

app.get('/api/me', requireCustomer, (req, res) => {
  const c = req.customer;
  const news = db.prepare(`SELECT id, title, body, created_at FROM announcements
                           WHERE created_at > datetime('now', '-30 days') ORDER BY id DESC LIMIT 3`).all();
  res.json({
    businessName: config.businessName,
    name: c.name,
    code: c.code,
    stamps: c.stamps,
    stampsForReward: config.stampsForReward,
    totalStamps: c.total_stamps,
    newsOptIn: !!c.news_opt_in,
    hasBirthday: !!c.birth_month,
    email: c.email,
    hasPassword: !!c.password_hash,
    memberSince: c.created_at,
    rewards: activeRewards(c.id).map(formatReward),
    news,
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
  if (!safeEqual(m[3], qrSig(code, ts36))) return { error: 'QR non valido' };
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
    title: `Ciao ${firstName(req.customer.name)}! ☕`,
    body: 'Le notifiche funzionano. Ti scriveremo solo per cose belle, promesso.',
    url: '/card', tag: 'test',
  });
  res.json({ sent });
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

function staffView(c) {
  const { month, day } = nowInTz(config.timeZone);
  const lastStampAgo = c.last_stamp_at ? Math.round((Date.now() - Date.parse(c.last_stamp_at.replace(' ', 'T') + 'Z')) / 1000) : null;
  return {
    code: c.code,
    name: c.name,
    stamps: c.stamps,
    stampsForReward: config.stampsForReward,
    totalStamps: c.total_stamps,
    memberSince: c.created_at,
    birthdayToday: c.birth_month === month && c.birth_day === day,
    lastStampSecondsAgo: lastStampAgo,
    rewards: activeRewards(c.id).map(formatReward),
  };
}

function findByCode(req, res) {
  const c = db.prepare('SELECT * FROM customers WHERE code = ?').get(normalizeCode(req.params.code));
  if (!c) res.status(404).json({ error: 'Tessera non trovata' });
  return c;
}

app.get('/api/staff/customer/:code', requireRole('staff'), (req, res) => {
  const scan = parseScan(req.params.code);
  if (scan.error) return res.status(409).json({ error: scan.error });
  const c = db.prepare('SELECT * FROM customers WHERE code = ?').get(scan.code);
  if (!c) return res.status(404).json({ error: 'Tessera non trovata' });
  res.json({ ...staffView(c), scanVerified: scan.verified });
});

app.post('/api/staff/customer/:code/stamp', requireRole('staff'), (req, res) => {
  const c = findByCode(req, res);
  if (!c) return;
  const count = Math.trunc(Number(req.body?.count ?? 1));
  if (!(count >= -1 && count <= 5) || count === 0) return res.status(400).json({ error: 'Numero di timbri non valido' });

  const earned = tx(() => {
    if (count < 0) {
      if (c.stamps <= 0) return 0;
      db.prepare('UPDATE customers SET stamps = stamps - 1, total_stamps = total_stamps - 1 WHERE id = ?').run(c.id);
      logEvent(c.id, 'unstamp', 1);
      return 0;
    }
    const n = config.stampsForReward;
    const total = c.stamps + count;
    const rewards = Math.floor(total / n);
    db.prepare(`UPDATE customers SET stamps = ?, total_stamps = total_stamps + ?, last_stamp_at = datetime('now') WHERE id = ?`)
      .run(total % n, count, c.id);
    logEvent(c.id, 'stamp', count);
    for (let i = 0; i < rewards; i++) addReward(c.id, 'stamps', 0);
    return rewards;
  });

  if (earned > 0) {
    sendToCustomer(c.id, {
      title: 'Tessera completata! 🎉',
      body: `Grazie ${firstName(c.name)}! Il prossimo caffè lo offriamo noi.`,
      url: '/card', tag: 'reward',
    }).catch(() => {});
  }
  const fresh = db.prepare('SELECT * FROM customers WHERE id = ?').get(c.id);
  res.json({ ...staffView(fresh), earned });
});

app.post('/api/staff/reward/:id/redeem', requireRole('staff'), (req, res) => {
  const r = db.prepare(`UPDATE rewards SET redeemed_at = datetime('now')
                        WHERE id = ? AND redeemed_at IS NULL AND (expires_at IS NULL OR expires_at > datetime('now'))
                        RETURNING customer_id`).get(Number(req.params.id));
  if (!r) return res.status(409).json({ error: 'Omaggio già usato o scaduto' });
  logEvent(r.customer_id, 'redeem');
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(r.customer_id);
  res.json(staffView(c));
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
    stamps7d: one(`SELECT COALESCE(SUM(amount), 0) FROM events WHERE type = 'stamp' AND created_at > datetime('now', '-7 days')`),
    redeemed30d: one(`SELECT COUNT(*) FROM events WHERE type = 'redeem' AND created_at > datetime('now', '-30 days')`),
    pendingRewards: one(`SELECT COUNT(*) FROM rewards WHERE redeemed_at IS NULL AND (expires_at IS NULL OR expires_at > datetime('now'))`),
    lastAnnouncementAt: last?.created_at ?? null,
    announceMinDays: config.announceMinDays,
  });
});

app.get('/api/admin/customers', requireRole('admin'), (req, res) => {
  const q = `%${cleanText(req.query.q, 60)}%`;
  const rows = db.prepare(`
    SELECT c.id, c.name, c.email, c.code, c.token, c.stamps, c.total_stamps, c.created_at, c.birth_month, c.birth_day,
           c.news_opt_in, EXISTS (SELECT 1 FROM push_subs p WHERE p.customer_id = c.id) AS has_push
    FROM customers c
    WHERE c.name LIKE ? OR IFNULL(c.email, '') LIKE ? OR c.code LIKE ?
    ORDER BY c.id DESC LIMIT 50`).all(q, q, q);
  res.json(rows.map(({ token, ...r }) => ({ ...r, cardLink: `${config.publicUrl}/card?t=${token}` })));
});

app.get('/api/admin/announcements', requireRole('admin'), (req, res) => {
  res.json(db.prepare('SELECT * FROM announcements ORDER BY id DESC LIMIT 20').all());
});

app.post('/api/admin/announce', requireRole('admin'), async (req, res) => {
  const title = cleanText(req.body?.title, 60);
  const body = cleanText(req.body?.body, 180);
  if (!title || !body) return res.status(400).json({ error: 'Titolo e testo sono obbligatori' });

  const recent = db.prepare(`SELECT created_at FROM announcements WHERE created_at > datetime('now', ?) ORDER BY id DESC LIMIT 1`)
    .get(`-${config.announceMinDays} days`);
  if (recent && !req.body?.force) {
    return res.status(429).json({
      error: `Avete già mandato una novità negli ultimi ${config.announceMinDays} giorni. Meglio non esagerare!`,
      canForce: true,
    });
  }

  const subs = db.prepare(`SELECT p.* FROM push_subs p JOIN customers c ON c.id = p.customer_id WHERE c.news_opt_in = 1`).all();
  const { lastInsertRowid: id } = db.prepare('INSERT INTO announcements (title, body, recipients) VALUES (?, ?, ?)')
    .run(title, body, new Set(subs.map((s) => s.customer_id)).size);
  const delivered = await sendToSubs(subs, { title, body, url: '/card#news', tag: `news-${id}` });
  db.prepare('UPDATE announcements SET delivered = ? WHERE id = ?').run(delivered, id);
  res.json({ id, recipients: subs.length, delivered });
});

// ---------------------------------------------------------------- statici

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
