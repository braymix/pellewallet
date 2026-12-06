import * as webpush from 'web-push';
import { db, getSetting, setSetting } from './db.js';
import { config } from './config.js';
import { render } from './i18n.js';

let publicKey = null;

export function initPush() {
  let pub = getSetting('vapid_public');
  let priv = getSetting('vapid_private');
  if (!pub || !priv) {
    ({ publicKey: pub, privateKey: priv } = webpush.generateVAPIDKeys());
    setSetting('vapid_public', pub);
    setSetting('vapid_private', priv);
    console.log('Generate nuove chiavi VAPID per le notifiche push.');
  }
  webpush.setVapidDetails(config.vapidSubject, pub, priv);
  publicKey = pub;
}

export const getPublicKey = () => publicKey;

// I testi marcati (vedi i18n.js) arrivano nella lingua di ogni telefono.
async function sendOne(sub, payload, table) {
  const msg = { ...payload, title: render(payload.title, sub.lang), body: render(payload.body, sub.lang) };
  try {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(msg),
      { TTL: 60 * 60 * 24 },
    );
    return true;
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      // Iscrizione scaduta o revocata dal browser: la togliamo.
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(sub.id);
    } else {
      console.warn('Errore push', err.statusCode || '', err.body || err.message);
    }
    return false;
  }
}

/** Invia a un elenco di iscrizioni, 20 alla volta. Restituisce quante sono andate a buon fine. */
export async function sendToSubs(subs, payload, table = 'push_subs') {
  let ok = 0;
  for (let i = 0; i < subs.length; i += 20) {
    const results = await Promise.all(subs.slice(i, i + 20).map((s) => sendOne(s, payload, table)));
    ok += results.filter(Boolean).length;
  }
  return ok;
}

export function sendToCustomer(customerId, payload) {
  const subs = db.prepare('SELECT p.*, c.lang FROM push_subs p JOIN customers c ON c.id = p.customer_id WHERE p.customer_id = ?').all(customerId);
  return sendToSubs(subs, payload);
}

/**
 * Avvisa i telefoni dello staff. Contano solo le iscrizioni ancora valide: persona attiva con lo stesso PIN,
 * proprietari, oppure PIN condiviso finché non ci sono PIN personali.
 */
export function sendToStaff(payload) {
  const subs = db.prepare(`
    SELECT p.* FROM staff_push_subs p LEFT JOIN staff s ON s.id = p.staff_id
    WHERE p.role = 'admin'
       OR (p.staff_id > 0 AND s.active = 1 AND s.gen = p.gen)
       OR (p.staff_id = 0 AND NOT EXISTS (SELECT 1 FROM staff WHERE active = 1))`).all();
  return sendToSubs(subs, payload, 'staff_push_subs');
}
