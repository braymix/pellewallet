// Funzioni condivise tra le pagine.
export const $ = (sel, root = document) => root.querySelector(sel);

export function toast(msg, ms = 2600) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), ms);
}

export async function api(url, { token, method = 'GET', body } = {}) {
  const headers = {};
  if (token) headers['x-card-token'] = token;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Errore ${res.status}`);
    Object.assign(err, { status: res.status, data });
    throw err;
  }
  return data;
}

/** Le date dal server sono UTC nel formato SQLite "YYYY-MM-DD HH:MM:SS". */
export const parseDbDate = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z') : null);
export const fmtDate = (s, opts = { day: 'numeric', month: 'long' }) =>
  s ? parseDbDate(s).toLocaleDateString('it-IT', opts) : '';

export async function loadConfig() {
  const cfg = await api('/api/config');
  document.querySelectorAll('[data-biz]').forEach((el) => (el.textContent = cfg.businessName));
  document.title = document.title.replace('{biz}', cfg.businessName);
  return cfg;
}

export function registerSW() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
}

/**
 * Link "Aggiungi a Google Calendar" per una prenotazione. L'orario è quello del locale (fuso di Roma)
 * e si tiene il tavolo per due ore.
 */
export function googleCalendarUrl(b, businessName) {
  const start = new Date(`${b.date}T${b.time}:00Z`);
  const end = new Date(start.getTime() + 2 * 3600_000);
  const fmt = (d) => d.toISOString().slice(0, 19).replace(/[-:]/g, '');
  const people = b.party === 1 ? '1 persona' : `${b.party} persone`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${b.service || 'Tavolo'} da ${businessName}`,
    dates: `${fmt(start)}/${fmt(end)}`,
    ctz: 'Europe/Rome',
    details: `Prenotazione a nome ${b.name}, ${people}.${b.notes ? ' Note: ' + b.notes : ''}\nPer disdire: ${location.origin}/prenota`,
    location: businessName,
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}

/** Pulsanti-link per aggiungere una prenotazione a Google Calendar o al calendario di iPhone (.ics). */
export function calendarButtons(b, businessName) {
  const google = document.createElement('a');
  google.className = 'btn ghost small';
  google.href = googleCalendarUrl(b, businessName);
  google.target = '_blank';
  google.rel = 'noopener';
  google.textContent = '📅 Google Calendar';
  const ics = document.createElement('a');
  ics.className = 'btn ghost small';
  ics.href = `/api/booking/${encodeURIComponent(b.token)}/calendar.ics`;
  ics.textContent = '📆 Calendario iPhone';
  return [google, ics];
}
