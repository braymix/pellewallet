import { db } from './db.js';
import { sendToCustomer } from './push.js';
import { render } from './i18n.js';

/**
 * Casella notifiche della tessera: ogni messaggio personale (benvenuto, compleanno, premio
 * sbloccato, punti in scadenza, regali) resta nella tessera, anche per chi non ha le notifiche push.
 * Le novità del locale non vengono copiate qui: si leggono dalla tabella announcements.
 * Titolo e testo si salvano marcati (M() di i18n.js) e si traducono nella lingua di chi legge.
 */
export async function notify(customerId, { kind, title, body, url = '/card#notifiche', push = true }) {
  const { lastInsertRowid: id } = db.prepare('INSERT INTO inbox (customer_id, kind, title, body) VALUES (?, ?, ?, ?)')
    .run(customerId, kind, title, body);
  if (push) await sendToCustomer(customerId, { title, body, url, tag: `inbox-${id}` }).catch(() => {});
  return id;
}

const INBOX_DAYS = 90;
const NEWS_DAYS = 30;

/** Messaggi personali + novità del locale, dal più recente. Gli id hanno un prefisso: p = personale, n = novità. */
export function inboxFor(customerId, lang) {
  const personal = db.prepare(`SELECT id, kind, title, body, created_at, read_at FROM inbox
                               WHERE customer_id = ? AND created_at > datetime('now', ?) ORDER BY id DESC LIMIT 50`)
    .all(customerId, `-${INBOX_DAYS} days`)
    .map((m) => ({ id: `p${m.id}`, kind: m.kind, title: render(m.title, lang), body: render(m.body, lang), createdAt: m.created_at, read: !!m.read_at }));
  const news = db.prepare(`SELECT a.id, a.title, a.body, a.url, a.created_at, r.read_at FROM announcements a
                           LEFT JOIN announcement_reads r ON r.announcement_id = a.id AND r.customer_id = ?
                           WHERE a.deleted_at IS NULL AND a.created_at > datetime('now', ?) ORDER BY a.id DESC LIMIT 10`)
    .all(customerId, `-${NEWS_DAYS} days`)
    .map((a) => ({ id: `n${a.id}`, kind: 'news', title: render(a.title, lang), body: render(a.body, lang), url: a.url, createdAt: a.created_at, read: !!a.read_at }));
  return [...personal, ...news].sort((x, y) => (x.createdAt < y.createdAt ? 1 : x.createdAt > y.createdAt ? -1 : 0));
}

/** Segna come letti (o da leggere) i messaggi indicati, oppure tutti. */
export function markRead(customerId, ids, read = true) {
  const all = ids === 'all' ? inboxFor(customerId).map((m) => m.id) : ids;
  for (const raw of all) {
    const m = /^([pn])(\d+)$/.exec(String(raw));
    if (!m) continue;
    const id = Number(m[2]);
    if (m[1] === 'p') {
      db.prepare(`UPDATE inbox SET read_at = ${read ? "datetime('now')" : 'NULL'} WHERE id = ? AND customer_id = ?`).run(id, customerId);
    } else if (read) {
      db.prepare(`INSERT OR IGNORE INTO announcement_reads (customer_id, announcement_id) VALUES (?, ?)`).run(customerId, id);
    } else {
      db.prepare('DELETE FROM announcement_reads WHERE customer_id = ? AND announcement_id = ?').run(customerId, id);
    }
  }
}
