import { db, tx, getSetting, setSetting } from './db.js';
import { config } from './config.js';
import { localNow, firstName } from './util.js';
import { notify } from './inbox.js';
import { specialFor, hasSpecial, mediaUrl } from './menus.js';
import { M, P, C, T } from './i18n.js';

// Regole delle prenotazioni online: modificabili dal pannello dei proprietari, salvate in settings.
const RULES = {
  enabled: { key: 'booking_enabled', def: 0, min: 0, max: 1 },
  maxPartyOnline: { key: 'booking_max_party', def: 8, min: 1, max: 50 },
  daysAhead: { key: 'booking_days_ahead', def: 30, min: 1, max: 180 },
  noticeMinutes: { key: 'booking_notice_minutes', def: 120, min: 0, max: 2880 },
  callDaysBefore: { key: 'booking_call_days', def: 2, min: 0, max: 14 }, // 0 = nessuna telefonata di conferma
  reminderHour: { key: 'booking_reminder_hour', def: 10, min: 0, max: 20 }, // 0 = nessun promemoria
};

export function bookingSettings() {
  const out = {};
  for (const [name, r] of Object.entries(RULES)) {
    const v = getSetting(r.key);
    out[name] = v === null ? r.def : Number(v);
  }
  out.enabled = !!out.enabled;
  out.phone = getSetting('booking_phone') ?? '';
  return out;
}

/** Salva le regole valide; restituisce un messaggio d'errore o null. */
export function saveBookingSettings(input) {
  for (const [name, r] of Object.entries(RULES)) {
    if (input[name] === undefined) continue;
    const v = Number(input[name]);
    if (!Number.isFinite(v) || v < r.min || v > r.max) return M('Valore non valido per {name} (tra {min} e {max})', { name, min: r.min, max: r.max });
  }
  for (const [name, r] of Object.entries(RULES)) if (input[name] !== undefined) setSetting(r.key, Number(input[name]));
  if (input.phone !== undefined) setSetting('booking_phone', String(input.phone).replace(/\s+/g, ' ').trim().slice(0, 40));
  return null;
}

// Le prenotazioni in questi stati occupano posti.
export const ACTIVE = ['pending', 'confirmed', 'arrived'];
export const STATUSES = [...ACTIVE, 'noshow', 'cancelled', 'rejected'];
const ACTIVE_SQL = `status IN ('pending', 'confirmed', 'arrived')`;

export const validDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && !Number.isNaN(Date.parse(s)) && new Date(s + 'T00:00:00Z').toISOString().startsWith(s);
export const validTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export const toMin = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
const fromMin = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekday = (date) => new Date(date + 'T00:00:00Z').getUTCDay();
export const today = () => localNow(config.timeZone).date;

export const allServices = () => db.prepare('SELECT * FROM booking_services ORDER BY first_time, id').all();

/** Orari di arrivo di un servizio, dal primo all'ultimo ogni step_minutes. */
export function serviceTimes(s) {
  const out = [];
  for (let m = toMin(s.first_time); m <= toMin(s.last_time); m += s.step_minutes) out.push(fromMin(m));
  return out;
}

/** Al primo avvio: pranzo e cena di partenza, da sistemare nel pannello. Le prenotazioni online restano spente. */
export function ensureBookingDefaults() {
  if (getSetting('booking_seeded')) return;
  tx(() => {
    if (!db.prepare('SELECT 1 FROM booking_services LIMIT 1').get()) {
      const ins = db.prepare('INSERT INTO booking_services (name, first_time, last_time, step_minutes, capacity) VALUES (?, ?, ?, ?, ?)');
      ins.run('Pranzo', '12:00', '14:00', 30, 40);
      ins.run('Cena', '19:30', '21:30', 30, 40);
    }
    setSetting('booking_seeded', new Date().toISOString());
  });
}

/**
 * Servizi di un giorno con capienza effettiva (orari della settimana + chiusure e giorni speciali)
 * e coperti già occupati, in tutto e per orario di arrivo. excludeId serve quando si modifica una prenotazione.
 */
export function dayPlan(date, { excludeId = 0, services = allServices().filter((s) => s.active) } = {}) {
  const closures = db.prepare('SELECT * FROM booking_closures WHERE date = ?').all(date);
  const booked = db.prepare(`SELECT service_id, time, SUM(party) AS covers FROM bookings
                             WHERE date = ? AND ${ACTIVE_SQL} AND id <> ? GROUP BY service_id, time`).all(date, excludeId);
  const wd = String(weekday(date));
  return services.map((s) => {
    const special = closures.find((c) => c.service_id === s.id) ?? closures.find((c) => c.service_id === null);
    const open = !!s.active && (special ? special.capacity !== null : s.weekdays.includes(wd));
    const byTime = {};
    let covers = 0;
    for (const b of booked) {
      if (b.service_id !== s.id) continue;
      byTime[b.time] = b.covers;
      covers += b.covers;
    }
    return {
      id: s.id, name: s.name, active: !!s.active, open,
      capacity: open ? special?.capacity ?? s.capacity : 0,
      slotCapacity: s.slot_capacity, times: serviceTimes(s), covers, byTime, note: special?.note || null,
    };
  });
}

function slotFree(svc, time, party) {
  if (!svc.open || svc.covers + party > svc.capacity) return false;
  return !svc.slotCapacity || (svc.byTime[time] || 0) + party <= svc.slotCapacity;
}

/** Periodo prenotabile online e ora attuale nel fuso del locale. */
function onlineWindow() {
  const rules = bookingSettings();
  const now = localNow(config.timeZone);
  return { rules, today: now.date, nowMin: now.minutes, lastDay: addDays(now.date, rules.daysAhead) };
}

// Online non si prenota con meno di noticeMinutes di anticipo (anche a cavallo della mezzanotte).
function tooSoon(w, date, time) {
  const days = (Date.parse(date) - Date.parse(w.today)) / 86_400_000;
  return days * 1440 + toMin(time) - w.nowMin < w.rules.noticeMinutes;
}

function publicServices(w, date, party) {
  if (date < w.today || date > w.lastDay) return [];
  return dayPlan(date).filter((s) => s.open).map((s) => {
    const sd = specialFor(date, s.id);
    return {
      id: s.id, name: s.name, note: s.note,
      special: sd ? { id: sd.id, title: sd.title, description: sd.description, photo: mediaUrl(sd.media_id) } : null,
      free: Math.max(0, s.capacity - s.covers), capacity: s.capacity,
      slots: s.times.map((t) => ({ time: t, free: !tooSoon(w, date, t) && slotFree(s, t, party) })),
    };
  });
}

export function bookingInfo() {
  const w = onlineWindow();
  return {
    enabled: w.rules.enabled, phone: w.rules.phone, maxPartyOnline: w.rules.maxPartyOnline,
    noticeMinutes: w.rules.noticeMinutes, today: w.today, lastDay: w.lastDay,
  };
}

/** Orari liberi di un giorno per i clienti: solo sì/no, senza dire quante persone ci sono. */
export function publicDay(date, party) {
  return publicServices(onlineWindow(), date, party).map(({ free, capacity, ...s }) => s);
}

/** Calendario per i clienti: per ogni giorno closed | full | few | free (out = fuori dal periodo prenotabile). */
export function publicCalendar(from, days, party) {
  const w = onlineWindow();
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    if (!w.rules.enabled || date < w.today || date > w.lastDay) { out.push({ date, status: 'out' }); continue; }
    const svcs = publicServices(w, date, party);
    let status = 'closed';
    if (svcs.length) {
      const free = svcs.filter((s) => s.slots.some((x) => x.free));
      const left = svcs.reduce((n, s) => n + s.free, 0);
      const cap = svcs.reduce((n, s) => n + s.capacity, 0);
      status = !free.length ? 'full' : left < cap * 0.25 ? 'few' : 'free';
    }
    out.push({ date, status, special: hasSpecial(date), services: svcs.map((s) => ({ name: s.name, free: s.slots.some((x) => x.free) })) });
  }
  return out;
}

/**
 * Controlla se una prenotazione ci sta. Online le regole sono rigide; lo staff può andare oltre
 * (servizio chiuso, posti finiti) dopo un avviso, ma non con dati non validi.
 * Restituisce null, { error } oppure { warning }.
 */
export function checkBooking({ date, serviceId, time, party }, { online, excludeId = 0 }) {
  if (!validDate(date)) return { error: 'Data non valida' };
  if (!validTime(time)) return { error: 'Orario non valido' };
  if (!Number.isInteger(party) || party < 1 || party > 500) return { error: 'Numero di persone non valido' };
  const services = online ? undefined : allServices();
  const svc = dayPlan(date, { excludeId, services }).find((s) => s.id === serviceId);
  if (!svc) return { error: 'Servizio non trovato' };

  if (online) {
    const w = onlineWindow();
    if (!w.rules.enabled) return { error: 'Le prenotazioni online non sono attive' };
    if (party > w.rules.maxPartyOnline) {
      return {
        error: w.rules.phone
          ? M('Per più di {people} chiamaci al {phone}', { people: P(w.rules.maxPartyOnline, '1 persona', '{n} persone'), phone: w.rules.phone })
          : M('Per più di {people} chiamaci', { people: P(w.rules.maxPartyOnline, '1 persona', '{n} persone') }),
      };
    }
    if (date < w.today || date > w.lastDay) return { error: 'Data fuori dal periodo prenotabile' };
    if (!svc.open || !svc.times.includes(time)) return { error: 'Orario non disponibile' };
    if (tooSoon(w, date, time)) {
      return {
        error: w.rules.phone
          ? M('Troppo tardi per prenotare online questo orario: chiamaci al {phone}', { phone: w.rules.phone })
          : 'Troppo tardi per prenotare online questo orario: chiamaci',
      };
    }
    if (!slotFree(svc, time, party)) return { error: 'Questo orario si è appena riempito: scegline un altro' };
    return null;
  }

  const warnings = [];
  // Testi marcati (i18n.js): lo staff li legge nella sua lingua, anche nello storico.
  if (!svc.open) warnings.push({ kind: 'closed', text: M('{service} quel giorno è chiuso', { service: C(svc.name) }) + (svc.note ? ` (${svc.note})` : '') });
  else if (svc.covers + party > svc.capacity) {
    warnings.push({ kind: 'capacity', text: M('{service} va oltre la capienza: {n} coperti su {cap}', { service: C(svc.name), n: svc.covers + party, cap: svc.capacity }) });
  }
  const atTime = svc.byTime[time] || 0;
  if (svc.open && svc.slotCapacity && atTime + party > svc.slotCapacity) {
    warnings.push({ kind: 'slot', text: M('Alle {time} arrivano già {people} (massimo {max} per orario)', { time, people: P(atTime, '1 persona', '{n} persone'), max: svc.slotCapacity }) });
  }
  return warnings.length ? { warning: warnings.map((w) => w.text).join('. '), warnings } : null;
}

/**
 * Per una modifica dello staff: tiene solo gli avvisi che la modifica peggiora
 * (stesso giorno e servizio con meno o uguali persone non toglie posti a nessuno).
 */
export function worseningWarning(chk, old, v) {
  if (!chk?.warnings) return chk;
  const sameService = old.date === v.date && old.service_id === v.serviceId;
  const notBigger = v.party <= old.party;
  const kept = chk.warnings.filter((w) => !(sameService && (w.kind === 'closed'
    || (w.kind === 'capacity' && notBigger) || (w.kind === 'slot' && notBigger && old.time === v.time))));
  return kept.length ? { warning: kept.map((w) => w.text).join('. '), warnings: kept } : null;
}

export function logBooking(bookingId, action, detail, byName) {
  db.prepare('INSERT INTO booking_log (booking_id, action, detail, by_name) VALUES (?, ?, ?, ?)')
    .run(bookingId, action, detail ?? null, byName ?? null);
}

export function bookingView(b) {
  return {
    id: b.id, date: b.date, serviceId: b.service_id, time: b.time, party: b.party,
    name: b.name, phone: b.phone, email: b.email, notes: b.notes, table: b.table_name,
    status: b.status, source: b.source, customerId: b.customer_id, createdAt: b.created_at, updatedAt: b.updated_at,
    calledAt: b.called_at, callAttempts: b.call_attempts, lastCallAt: b.last_call_at,
  };
}

/** Ciò che vede il cliente della sua prenotazione (il nome del servizio lo traduce la pagina). */
export function publicBookingView(b) {
  const now = localNow(config.timeZone);
  const future = b.date > now.date || (b.date === now.date && toMin(b.time) > now.minutes);
  const service = db.prepare('SELECT name FROM booking_services WHERE id = ?').get(b.service_id)?.name ?? '';
  return {
    token: b.token, date: b.date, time: b.time, party: b.party, name: b.name, notes: b.notes,
    service, status: b.status, canCancel: future && ['pending', 'confirmed'].includes(b.status),
  };
}

/** Istante UTC di un orario del locale ("YYYY-MM-DD", "HH:MM"), con l'ora legale giusta. */
export function localToUtc(date, time, timeZone = config.timeZone) {
  const naive = Date.parse(`${date}T${time}:00Z`);
  const offsetAt = (ms) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - ms;
  };
  // Due passaggi bastano anche a cavallo del cambio d'ora.
  let utc = naive - offsetAt(naive);
  utc = naive - offsetAt(utc);
  return new Date(utc);
}

const icsText = (s) => String(s).replace(/[\\;,]/g, (c) => `\\${c}`).replace(/\r?\n/g, '\\n');
const icsDate = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
// Le righe di un .ics non devono superare 75 byte: le più lunghe vanno a capo con uno spazio davanti.
function icsFold(line) {
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 74) { out.push(cur); cur = ' '; }
    cur += ch;
  }
  return [...out, cur].join('\r\n');
}

/** File .ics (calendario di iPhone, Outlook...) di una prenotazione, con un avviso 2 ore prima, nella lingua di chi lo scarica. */
export function bookingIcs(b, { businessName, publicUrl, lang }) {
  const { t, tn } = T(lang);
  const service = t(db.prepare('SELECT name FROM booking_services WHERE id = ?').get(b.service_id)?.name ?? 'Tavolo');
  const start = localToUtc(b.date, b.time);
  const end = new Date(start.getTime() + 2 * 3600_000);
  const people = tn(b.party, '1 persona', '{n} persone');
  const title = t('{service} da {biz}', { service, biz: businessName });
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//${icsText(businessName)}//Prenotazioni//IT`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:booking-${b.token}@${new URL(publicUrl).host}`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsText(title)}`,
    `LOCATION:${icsText(businessName)}`,
    `DESCRIPTION:${icsText(t('Prenotazione a nome {name}, {people}.', { name: b.name, people })
      + (b.notes ? ' ' + t('Note: {notes}', { notes: b.notes }) : '')
      + '\n' + t('Per disdire: {url}', { url: `${publicUrl}/prenota` }))}`,
    `STATUS:${['cancelled', 'rejected'].includes(b.status) ? 'CANCELLED' : 'CONFIRMED'}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(title)}`, 'TRIGGER:-PT2H', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR',
  ];
  return lines.map(icsFold).join('\r\n') + '\r\n';
}

// Il promemoria parte dall'ora scelta fino alle 21: chi prenota la sera per il giorno dopo non viene svegliato di notte.
const REMINDER_LAST_HOUR = 21;

/**
 * Il giorno prima ricorda la prenotazione confermata a chi ha prenotato con la tessera (notifica e casella).
 * Una volta sola; non a chi ha prenotato da meno di 6 ore, che se la ricorda di sicuro.
 */
export async function runBookingReminders() {
  const { reminderHour } = bookingSettings();
  if (!reminderHour) return 0;
  const now = localNow(config.timeZone);
  const hour = Math.floor(now.minutes / 60);
  if (hour < reminderHour || hour >= REMINDER_LAST_HOUR) return 0;

  const rows = db.prepare(`
    SELECT b.*, s.name AS service, c.name AS customer_name FROM bookings b
    JOIN customers c ON c.id = b.customer_id JOIN booking_services s ON s.id = b.service_id
    WHERE b.date = ? AND b.status = 'confirmed' AND b.reminded_at IS NULL
      AND b.created_at < datetime('now', '-6 hours')`).all(addDays(now.date, 1));
  for (const b of rows) {
    db.prepare(`UPDATE bookings SET reminded_at = datetime('now') WHERE id = ?`).run(b.id);
    await notify(b.customer_id, {
      kind: 'booking', url: '/card#tavolo',
      title: M('A domani, {name}! 🍽', { name: firstName(b.customer_name) }),
      body: M('Ti aspettiamo domani ({service}) alle {time}, {people}.', { service: C(b.service), time: b.time, people: P(b.party, '1 persona', '{n} persone') })
        + ' ' + M('Se non riesci a venire disdici dalla tessera, così liberiamo il tavolo.'),
    });
  }
  if (rows.length) console.log(`Prenotazioni: ${rows.length} promemoria per domani.`);
  return rows.length;
}

// Le prenotazioni restano nel libro per BOOKING_KEEP_MONTHS mesi, poi si cancellano (lo dice l'informativa).
export const BOOKING_KEEP_MONTHS = 12;

export function runBookingCleanup() {
  const r = db.prepare(`DELETE FROM bookings WHERE date < date('now', ?)`).run(`-${BOOKING_KEEP_MONTHS} months`);
  if (r.changes) console.log(`Privacy: cancellate ${r.changes} prenotazioni più vecchie di ${BOOKING_KEEP_MONTHS} mesi.`);
  return r.changes;
}
