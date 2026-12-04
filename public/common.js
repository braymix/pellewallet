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
