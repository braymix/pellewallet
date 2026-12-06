import { db } from './db.js';
import { addDays } from './bookings.js';

const weekday = (date) => String(new Date(date + 'T00:00:00Z').getUTCDay());

export const mediaUrl = (id) => (id ? `/media/${id}` : null);

/** Un menù con piatti e foto, come lo vedono pannello e clienti. */
export function menuView(m) {
  return {
    id: m.id, title: m.title, description: m.description, priceCents: m.price_cents,
    weekdays: m.weekdays, serviceId: m.service_id, active: !!m.active,
    items: db.prepare('SELECT section, name, description, price_cents FROM menu_items WHERE menu_id = ? ORDER BY sort, id').all(m.id)
      .map((i) => ({ section: i.section, name: i.name, description: i.description, priceCents: i.price_cents })),
    photos: db.prepare('SELECT id, media_id FROM menu_photos WHERE menu_id = ? ORDER BY sort, id').all(m.id)
      .map((p) => ({ id: p.id, url: mediaUrl(p.media_id) })),
  };
}

const serviceName = (id) => (id ? db.prepare('SELECT name FROM booking_services WHERE id = ?').get(id)?.name ?? null : null);

export function specialView(sd, { admin = false } = {}) {
  return {
    id: sd.id, date: sd.date, serviceId: sd.service_id, service: serviceName(sd.service_id),
    title: sd.title, description: sd.description, menuId: sd.menu_id, photo: mediaUrl(sd.media_id),
    ...(admin && {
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
export function menusForDay(date) {
  const wd = weekday(date);
  const services = db.prepare('SELECT id, name FROM booking_services WHERE active = 1 ORDER BY first_time, id').all();
  return services.map((s) => {
    const sd = specialFor(date, s.id);
    const special = sd?.menu_id ? db.prepare('SELECT * FROM menus WHERE id = ?').get(sd.menu_id) : null;
    const menus = special ? [special] : db.prepare(`SELECT * FROM menus WHERE active = 1 AND instr(weekdays, ?) > 0
                                                    AND (service_id IS NULL OR service_id = ?) ORDER BY id`).all(wd, s.id);
    return { service: { id: s.id, name: s.name }, special: sd ? specialView(sd) : null, menus: menus.map(menuView) };
  });
}

export function upcomingSpecials(from, days = 60) {
  return db.prepare('SELECT * FROM special_days WHERE date BETWEEN ? AND ? ORDER BY date, service_id IS NULL DESC, id')
    .all(from, addDays(from, days)).map((sd) => specialView(sd));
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
