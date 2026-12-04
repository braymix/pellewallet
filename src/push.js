import * as webpush from 'web-push';
import { db, getSetting, setSetting } from './db.js';
import { config } from './config.js';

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

async function sendOne(sub, payload) {
  try {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload),
      { TTL: 60 * 60 * 24 },
    );
    return true;
  } catch (err) {
    if (err.statusCode === 404 || err.statusCode === 410) {
      // Iscrizione scaduta o revocata dal browser: la togliamo.
      db.prepare('DELETE FROM push_subs WHERE id = ?').run(sub.id);
    } else {
      console.warn('Errore push', err.statusCode || '', err.body || err.message);
    }
    return false;
  }
}

/** Invia a un elenco di iscrizioni, 20 alla volta. Restituisce quante sono andate a buon fine. */
export async function sendToSubs(subs, payload) {
  let ok = 0;
  for (let i = 0; i < subs.length; i += 20) {
    const results = await Promise.all(subs.slice(i, i + 20).map((s) => sendOne(s, payload)));
    ok += results.filter(Boolean).length;
  }
  return ok;
}

export function sendToCustomer(customerId, payload) {
  const subs = db.prepare('SELECT * FROM push_subs WHERE customer_id = ?').all(customerId);
  return sendToSubs(subs, payload);
}
