import { db } from './db.js';
import { addDays } from './bookings.js';
import { DEFAULT_LANG, isLang } from '../public/i18n-core.js';

const weekday = (date) => String(new Date(date + 'T00:00:00Z').getUTCDay());

export const mediaUrl = (id) => (id ? `/media/${id}` : null);

// ---------------------------------------------------------------- traduzioni dei testi del menù

const parseTr = (json) => {
  try { const o = JSON.parse(json || '{}'); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; }
};

/**
 * Traduzioni arrivate dal pannello: { lingua: { campo: testo } }, solo lingue note (non l'italiano),
 * solo i campi indicati con la loro lunghezza massima, senza testi vuoti. null se non resta niente.
 */
export function cleanTranslations(input, fields) {
  if (!input || typeof input !== 'object') return null;
  const out = {};
  for (const [lang, vals] of Object.entries(input)) {
    if (!isLang(lang) || lang === DEFAULT_LANG || !vals || typeof vals !== 'object') continue;
    const o = {};
    for (const [f, max] of Object.entries(fields)) {
      const v = typeof vals[f] === 'string' ? vals[f].replace(/\s+/g, ' ').trim().slice(0, max) : '';
      if (v) o[f] = v;
    }
    if (Object.keys(o).length) out[lang] = o;
  }
  return Object.keys(out).length ? JSON.stringify(out) : null;
}

/** Il testo di un campo nella lingua chiesta, altrimenti quello italiano. */
const pick = (row, tr, lang, field) => (lang && lang !== DEFAULT_LANG && tr[lang]?.[field]) || row[field];

/**
 * Un menù con piatti e foto. Con lang: i testi in quella lingua (per i clienti).
 * Con admin: i testi italiani più tutte le traduzioni, per il pannello.
 */
export function menuView(m, { lang = null, admin = false } = {}) {
  const tr = parseTr(m.translations);
  const rows = db.prepare('SELECT section, name, description, price_cents, translations FROM menu_items WHERE menu_id = ? ORDER BY sort, id').all(m.id);
  const itemTr = rows.map((i) => parseTr(i.translations));
  // La sezione tradotta su un piatto vale per tutti i piatti della stessa sezione: così restano insieme.
  const sectionTr = {};
  rows.forEach((i, n) => { const v = lang && itemTr[n][lang]?.section; if (i.section && v && !sectionTr[i.section]) sectionTr[i.section] = v; });
  return {
    id: m.id, title: pick(m, tr, lang, 'title'), description: pick(m, tr, lang, 'description'), priceCents: m.price_cents,
    weekdays: m.weekdays, serviceId: m.service_id, active: !!m.active,
    ...(admin && { translations: tr }),
    items: rows.map((i, n) => ({
      section: (i.section && sectionTr[i.section]) || i.section,
      sectionKey: i.section,
      name: pick(i, itemTr[n], lang, 'name'),
      description: pick(i, itemTr[n], lang, 'description'),
      priceCents: i.price_cents,
      ...(admin && { translations: itemTr[n] }),
    })),
    photos: db.prepare('SELECT id, media_id FROM menu_photos WHERE menu_id = ? ORDER BY sort, id').all(m.id)
      .map((p) => ({ id: p.id, url: mediaUrl(p.media_id) })),
  };
}

const serviceName = (id) => (id ? db.prepare('SELECT name FROM booking_services WHERE id = ?').get(id)?.name ?? null : null);

export function specialView(sd, { admin = false, lang = null } = {}) {
  const tr = parseTr(sd.translations);
  return {
    id: sd.id, date: sd.date, serviceId: sd.service_id, service: serviceName(sd.service_id),
    title: pick(sd, tr, lang, 'title'), description: pick(sd, tr, lang, 'description'), menuId: sd.menu_id, photo: mediaUrl(sd.media_id),
    ...(admin && {
      translations: tr,
      mediaId: sd.media_id,
      capacity: sd.closure_id ? db.prepare('SELECT capacity FROM booking_closures WHERE id = ?').get(sd.closure_id)?.capacity ?? null : null,
      announcedAt: sd.announced_at,
    }),
  };
}

/** Giornate speciali di un giorno; quella di un servizio vale prima di quella di tutto il giorno. */
export function specialFor(date, serviceId) {
  const rows = db.prepare('SELECT * FROM special_days WHERE date = ? ORDER BY service_id IS NULL, id').all(date);
  return rows.find((r) => r.service_id === serviceId) ?? rows.find((r) => r.service_id === null) ?? null;
}

export const hasSpecial = (date) => !!db.prepare('SELECT 1 FROM special_days WHERE date = ?').get(date);

/**
 * Menù di un giorno, servizio per servizio. Nelle giornate speciali con un menù speciale si mostra solo quello;
 * negli altri giorni i menù attivi di quel giorno della settimana (per quel servizio o per tutti).
 */
export function menusForDay(date, lang = null) {
  const wd = weekday(date);
  const services = db.prepare('SELECT id, name FROM booking_services WHERE active = 1 ORDER BY first_time, id').all();
  return services.map((s) => {
    const sd = specialFor(date, s.id);
    const special = sd?.menu_id ? db.prepare('SELECT * FROM menus WHERE id = ?').get(sd.menu_id) : null;
    const menus = special ? [special] : db.prepare(`SELECT * FROM menus WHERE active = 1 AND instr(weekdays, ?) > 0
                                                    AND (service_id IS NULL OR service_id = ?) ORDER BY id`).all(wd, s.id);
    return { service: { id: s.id, name: s.name }, special: sd ? specialView(sd, { lang }) : null, menus: menus.map((m) => menuView(m, { lang })) };
  });
}

export function upcomingSpecials(from, days = 60, lang = null) {
  return db.prepare('SELECT * FROM special_days WHERE date BETWEEN ? AND ? ORDER BY date, service_id IS NULL DESC, id')
    .all(from, addDays(from, days)).map((sd) => specialView(sd, { lang }));
}

/** Cancella una foto che non è più usata da nessun menù né giornata speciale. */
export function pruneMedia(mediaId) {
  if (!mediaId) return;
  db.prepare(`DELETE FROM media WHERE id = ?
                AND NOT EXISTS (SELECT 1 FROM menu_photos WHERE media_id = ?)
                AND NOT EXISTS (SELECT 1 FROM special_days WHERE media_id = ?)`).run(mediaId, mediaId, mediaId);
}

/** Foto caricate ma mai salvate in un menù o in una giornata (es. modifica annullata): via dopo un giorno. */
export function pruneOrphanMedia() {
  const r = db.prepare(`DELETE FROM media WHERE created_at < datetime('now', '-1 day')
                          AND id NOT IN (SELECT media_id FROM menu_photos)
                          AND id NOT IN (SELECT media_id FROM special_days WHERE media_id IS NOT NULL)`).run();
  return r.changes;
}

/** Riconosce JPEG, PNG e WebP dai primi byte: non ci si fida del tipo dichiarato. */
export function sniffImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
