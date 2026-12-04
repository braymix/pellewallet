import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { config } from './src/config.js';
import { db, tx, getSetting, setSetting, addReward, logEvent, activeRewards } from './src/db.js';
import { initPush, getPublicKey, sendToCustomer, sendToSubs } from './src/push.js';
import { startScheduler } from './src/birthday.js';
import { generateCode, generateToken, normalizeCode, nowInTz, REWARD_LABELS, firstName, safeEqual } from './src/util.js';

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

const sign = (v) => crypto.createHmac('sha256', SESSION_SECRET).update(v).digest('base64url');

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

// Limite ai tentativi di PIN: 6 errori per IP ogni 15 minuti.
const loginFails = new Map();
function loginHandler(role, pin) {
  return (req, res) => {
    const key = req.ip;
    const now = Date.now();
    const rec = loginFails.get(key);
    if (rec && rec.until > now && rec.count >= 6) {
      return res.status(429).json({ error: 'Troppi tentativi, riprova tra qualche minuto' });
    }
    if (!safeEqual(String(req.body?.pin ?? ''), pin)) {
      const fresh = !rec || rec.until < now;
      loginFails.set(key, { count: fresh ? 1 : rec.count + 1, until: fresh ? now + 15 * 60_000 : rec.until });
      return res.status(401).json({ error: 'PIN errato' });
    }
    loginFails.delete(key);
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

app.post('/api/signup', (req, res) => {
  const b = req.body || {};
  const name = cleanText(b.name, 60);
  const email = cleanText(b.email, 120).toLowerCase() || null;
  const month = b.birthMonth ? Number(b.birthMonth) : null;
  const day = b.birthDay ? Number(b.birthDay) : null;

  if (!name) return res.status(400).json({ error: 'Scrivi il tuo nome' });
  if (!b.privacy) return res.status(400).json({ error: "Serve l'accettazione dell'informativa privacy" });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Email non valida' });
  if ((month || day) && !validBirthday(month, day)) return res.status(400).json({ error: 'Data di compleanno non valida' });

  const token = generateToken();
  const customer = tx(() => {
    let code;
    do code = generateCode(); while (db.prepare('SELECT 1 FROM customers WHERE code = ?').get(code));
    const { lastInsertRowid: id } = db.prepare(`
      INSERT INTO customers (token, code, name, email, birth_month, birth_day, news_opt_in)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(token, code, name, email, month, day, b.newsOptIn ? 1 : 0);
    logEvent(id, 'signup');
    addReward(id, 'welcome', config.welcomeRewardDays);
    return { id, code };
  });
  res.status(201).json({ token, code: customer.code });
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
    memberSince: c.created_at,
    rewards: activeRewards(c.id).map(formatReward),
    news,
  });
});

app.get('/api/me/qr.svg', requireCustomer, async (req, res) => {
  const svg = await QRCode.toString(`PW:${req.customer.code}`, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#2a160c', light: '#ffffff' } });
  res.type('image/svg+xml').set('Cache-Control', 'private, max-age=86400').send(svg);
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
  const c = findByCode(req, res);
  if (c) res.json(staffView(c));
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
