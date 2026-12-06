import { $, api, toast, parseDbDate, loadConfig, registerSW } from '/common.js';

// Libro delle prenotazioni per lo staff. Gli ultimi giorni scaricati restano sul telefono,
// così il libro si consulta anche senza rete (in sola lettura).
loadConfig().catch(() => {});
registerSW();

const CACHE_KEY = 'libro_cache';
const STATUS = {
  pending: { label: 'Da confermare', cls: 'st-pending' },
  confirmed: { label: 'Confermata', cls: 'st-confirmed' },
  arrived: { label: 'Arrivati', cls: 'st-arrived' },
  noshow: { label: 'Non venuti', cls: 'st-noshow' },
  cancelled: { label: 'Disdetta', cls: 'st-off' },
  rejected: { label: 'Rifiutata', cls: 'st-off' },
};
// Azioni proposte per ogni stato, nell'ordine in cui servono di più.
const ACTIONS = {
  pending: [['confirmed', '✓ Conferma'], ['rejected', '✕ Rifiuta']],
  confirmed: [['arrived', '✓ Arrivati'], ['noshow', 'Non venuti'], ['cancelled', 'Disdici'], ['pending', 'Rimetti in attesa']],
  arrived: [['confirmed', 'Annulla arrivo']],
  noshow: [['arrived', 'Sono arrivati'], ['confirmed', 'Rimetti confermata']],
  cancelled: [['confirmed', 'Rimetti confermata']],
  rejected: [['confirmed', 'Conferma lo stesso']],
};
const ACTIVE = ['pending', 'confirmed', 'arrived'];

const localDate = (d = new Date()) => d.toLocaleDateString('en-CA');
function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dayName = (date, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Date(date + 'T12:00:00Z').toLocaleDateString('it-IT', { ...opts, timeZone: 'UTC' });
const persons = (n) => (n === 1 ? '1 persona' : `${n} persone`);

function loadCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || null; } catch { return null; }
}
function saveCache() {
  // Teniamo al massimo 40 giorni, dalla settimana scorsa in poi.
  const keep = Object.keys(state.days).filter((d) => d >= addDays(localDate(), -7)).sort().slice(0, 40);
  state.days = Object.fromEntries(keep.map((d) => [d, state.days[d]]));
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ...state, online: undefined })); } catch { /* spazio finito */ }
}

const state = { days: {}, pending: [], toCall: [], services: [], tables: [], online: true, ...loadCache() };
let day = new URLSearchParams(location.search).get('d') || localDate();
let editing = null;

// ---------------------------------------------------------------- accesso

async function init() {
  let sess = null;
  try { sess = await api('/api/session'); } catch { /* offline: si usa ciò che è salvato */ }
  if (sess && !sess.role) {
    localStorage.removeItem(CACHE_KEY);
    $('#login').classList.remove('hidden');
    return $('#pin').focus();
  }
  if (sess?.staffName) $('#who').textContent = `Prenotazioni · ${sess.staffName}`;
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#add').classList.remove('hidden');
  render();
  load();
  initPush();
}

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-err').textContent = '';
  try {
    await api('/api/staff/login', { method: 'POST', body: { pin: $('#pin').value } });
    $('#pin').value = '';
    init();
  } catch (err) { $('#login-err').textContent = err.message; }
});

// ---------------------------------------------------------------- dati

async function load() {
  try {
    const r = await api(`/api/staff/bookings?from=${day}&days=7`);
    for (const p of r.plans) {
      state.days[p.date] = { services: p.services, bookings: r.bookings.filter((b) => b.date === p.date), at: Date.now() };
    }
    Object.assign(state, {
      pending: r.pending, toCall: r.toCall, callDaysBefore: r.callDaysBefore, services: r.services, tables: r.tables, online: true,
    });
    saveCache();
  } catch (err) {
    if (err.status === 401) return location.reload();
    state.online = false;
  }
  render();
}

setInterval(() => document.visibilityState === 'visible' && !$('#sheet').open && load(), 30_000);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && load());
addEventListener('online', load);

function goDay(d) {
  day = d;
  history.replaceState(null, '', d === localDate() ? '/libro' : `/libro?d=${d}`);
  render();
  load();
}
$('#prev').onclick = () => goDay(addDays(day, -1));
$('#next').onclick = () => goDay(addDays(day, 1));
$('#today').onclick = () => goDay(localDate());
$('#day-pick').addEventListener('change', (e) => e.target.value && goDay(e.target.value));
$('#print').onclick = () => print();

// ---------------------------------------------------------------- vista del giorno

function render() {
  const t = localDate();
  const rel = day === t ? 'Oggi · ' : day === addDays(t, 1) ? 'Domani · ' : day === addDays(t, -1) ? 'Ieri · ' : '';
  const label = rel + dayName(day);
  $('#day-label').textContent = label.charAt(0).toUpperCase() + label.slice(1);
  $('#print-title').textContent = `Prenotazioni di ${dayName(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
  $('#day-pick').value = day;

  const data = state.days[day];
  const off = $('#offline');
  off.classList.toggle('hidden', state.online);
  if (!state.online) {
    off.textContent = data
      ? `📴 Sei senza rete: dati aggiornati alle ${new Date(data.at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}. Le modifiche si fanno quando torna la connessione.`
      : '📴 Sei senza rete e questo giorno non è salvato sul telefono.';
  }

  // Richieste in attesa (di tutti i giorni); quelle dei prossimi giorni si confermano con la telefonata qui sotto.
  const calling = new Set(state.toCall.map((b) => b.id));
  const pending = state.pending.filter((b) => !calling.has(b.id));
  $('#pending-box').classList.toggle('hidden', !pending.length);
  $('#pending').replaceChildren(...pending.map((b) => bookingRow(b, { showDate: true })));
  renderCalls();

  const box = $('#services');
  box.replaceChildren();
  if (!data) return;
  if (!data.services.length) box.innerHTML = '<p class="muted center">Nessun servizio configurato: chiedi ai proprietari.</p>';
  for (const s of data.services) {
    const list = data.bookings.filter((b) => b.serviceId === s.id);
    const active = list.filter((b) => ACTIVE.includes(b.status));
    const inactive = list.filter((b) => !ACTIVE.includes(b.status));
    const confirmed = active.filter((b) => b.status !== 'pending').reduce((n, b) => n + b.party, 0);
    const waiting = active.filter((b) => b.status === 'pending').reduce((n, b) => n + b.party, 0);

    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.innerHTML = `<div class="svc-head"><h2></h2><button class="btn ghost small no-print">＋</button></div>
      <p class="muted small" style="margin:0"></p><div class="bar cover-bar"><i></i><i class="wait"></i></div><div class="list"></div>`;
    panel.querySelector('h2').textContent = s.name;
    panel.querySelector('button').onclick = () => openSheet(null, { serviceId: s.id });
    panel.querySelector('p').textContent = s.open
      ? `${confirmed} coperti confermati${waiting ? ` · ${waiting} in attesa` : ''} · capienza ${s.capacity}${s.note ? ` · ${s.note}` : ''}`
      : `Chiuso${s.note ? ` · ${s.note}` : ''}${list.length ? ' (ma ci sono prenotazioni!)' : ''}`;
    const cap = Math.max(s.capacity, confirmed + waiting, 1);
    const [barOk, barWait] = panel.querySelectorAll('.cover-bar i');
    barOk.style.width = `${(confirmed / cap) * 100}%`;
    barWait.style.width = `${(waiting / cap) * 100}%`;
    panel.querySelector('.cover-bar').classList.toggle('over', confirmed + waiting > s.capacity);

    const lb = panel.querySelector('.list');
    if (!active.length) lb.innerHTML = '<p class="muted small" style="margin:10px 0 0">Nessuna prenotazione.</p>';
    lb.append(...active.map((b) => bookingRow(b)));
    if (inactive.length) {
      const det = document.createElement('details');
      det.innerHTML = '<summary class="muted small" style="margin-top:10px;cursor:pointer"></summary>';
      det.firstChild.textContent = `Disdette, rifiutate e non venuti (${inactive.length})`;
      det.append(...inactive.map((b) => bookingRow(b)));
      lb.append(det);
    }
    box.append(panel);
  }
}

function bookingRow(b, { showDate = false } = {}) {
  const el = document.createElement('div');
  el.className = 'bk' + (ACTIVE.includes(b.status) ? '' : ' off');
  el.innerHTML = `<div class="time"></div>
    <div class="main"><div><span class="name"></span> <span class="st"></span></div><div class="meta"></div></div>
    <div class="acts no-print"></div>`;
  el.querySelector('.time').textContent = b.time;
  el.querySelector('.name').textContent = b.name;
  const st = el.querySelector('.st');
  st.textContent = STATUS[b.status].label;
  st.classList.add(STATUS[b.status].cls);

  const meta = el.querySelector('.meta');
  const svc = state.services.find((s) => s.id === b.serviceId)?.name;
  const bits = [
    showDate && `📅 ${dayName(b.date, { weekday: 'short', day: 'numeric', month: 'short' })}${svc ? ' · ' + svc : ''}`,
    `👥 ${persons(b.party)}`,
    b.table && `🪑 ${b.table}`,
    b.source === 'online' && '🌐 online',
    b.calledAt && '☎️ confermata al telefono',
  ].filter(Boolean);
  for (const t of bits) meta.append(Object.assign(document.createElement('span'), { textContent: t }));
  if (b.phone) {
    const a = document.createElement('a');
    a.href = `tel:${b.phone.replace(/\s/g, '')}`;
    a.textContent = `📞 ${b.phone}`;
    a.onclick = (e) => e.stopPropagation();
    meta.append(a);
  }
  if (b.notes) {
    const n = document.createElement('div');
    n.className = 'notes';
    n.textContent = b.notes;
    el.querySelector('.main').append(n);
  }
  el.querySelector('.main').onclick = () => openSheet(b);

  // Azioni rapide: conferma/rifiuta le richieste, segna gli arrivi del giorno.
  const acts = el.querySelector('.acts');
  const quick = b.status === 'pending' ? ACTIONS.pending
    : b.status === 'confirmed' && b.date <= localDate() ? [['arrived', '✓ Arrivati']] : [];
  for (const [to, label] of quick) {
    const btn = document.createElement('button');
    btn.className = to === 'rejected' ? 'btn danger small' : 'btn small';
    btn.textContent = label;
    btn.onclick = () => setStatus(b, to, btn);
    acts.append(btn);
  }
  return el;
}

// ---------------------------------------------------------------- telefonate di conferma

const when = (b) => `${dayName(b.date, { weekday: 'short', day: 'numeric', month: 'short' })} ${b.time}`;

function renderCalls() {
  const list = state.toCall;
  $('#call-box').classList.toggle('hidden', !list.length);
  if (!list.length) return;
  const days = state.callDaysBefore;
  $('#call-hint').textContent = `Prenotazioni online da oggi ai prossimi ${days === 1 ? 'giorno' : `${days} giorni`}: chiamale per confermare. Escono dalla lista quando le confermate.`;
  $('#call').replaceChildren(...list.map((b) => {
    const el = bookingRow(b, { showDate: true });
    const acts = el.querySelector('.acts');
    acts.replaceChildren();
    const mk = (label, cls, fn) => {
      const btn = document.createElement('button');
      btn.className = cls;
      btn.textContent = label;
      btn.onclick = () => fn(btn);
      acts.append(btn);
    };
    mk('✓ Ha confermato', 'btn small', (btn) => callOutcome(b, 'confirmed', btn));
    mk('Non risponde', 'btn ghost small', (btn) => callOutcome(b, 'noanswer', btn));
    mk('Disdice', 'btn danger small', (btn) => setStatus(b, 'cancelled', btn));
    if (b.callAttempts) {
      const t = parseDbDate(b.lastCallAt).toLocaleString('it-IT', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
      el.querySelector('.meta').append(Object.assign(document.createElement('span'), {
        textContent: `🔁 non ha risposto ${b.callAttempts === 1 ? '1 volta' : `${b.callAttempts} volte`} (ultima ${t})`,
      }));
    }
    return el;
  }));
}

async function callOutcome(b, outcome, button) {
  if (!state.online) return toast('Senza rete non si può modificare');
  button.disabled = true;
  try {
    await api(`/api/staff/bookings/${b.id}/call`, { method: 'POST', body: { outcome } });
    toast(outcome === 'confirmed' ? `${b.name}: confermata ✓` : `${b.name}: riproviamo più tardi`);
    await load();
  } catch (err) {
    toast(err.message);
    button.disabled = false;
  }
}

$('#call-copy').onclick = async () => {
  const text = state.toCall.map((b) => `${when(b)} · ${b.name} (${b.party}) · ${b.phone}`).join('\n');
  try { await navigator.clipboard.writeText(text); toast('Elenco copiato'); }
  catch { prompt('Elenco da chiamare:', text); }
};

async function setStatus(b, status, button, force = false) {
  if (!state.online) return toast('Senza rete non si può modificare');
  let reason = '';
  if (!force && ['rejected', 'cancelled'].includes(status)) {
    const r = prompt(`${status === 'rejected' ? 'Rifiutare' : 'Disdire'} la prenotazione di ${b.name}?\n\nMotivo (facoltativo${b.customerId ? ', lo legge il cliente' : ''}):`, '');
    if (r === null) return;
    reason = r;
  }
  if (button) button.disabled = true;
  try {
    const nb = await api(`/api/staff/bookings/${b.id}/status`, { method: 'POST', body: { status, reason, force } });
    toast(`${nb.name}: ${STATUS[nb.status].label.toLowerCase()}`);
    if ($('#sheet').open && editing?.id === b.id) openSheet(nb);
    await load();
    if ($('#q').value.trim()) search();
  } catch (err) {
    if (err.data?.needsConfirm && confirm(err.message)) return setStatus(b, status, button, true);
    if (!err.data?.needsConfirm) toast(err.message);
    if (button) button.disabled = false;
  }
}

// ---------------------------------------------------------------- ricerca

let qTimer;
$('#q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(search, 250); });

async function search() {
  const q = $('#q').value.trim();
  $('#search-box').classList.toggle('hidden', q.length < 2);
  $('#services').classList.toggle('hidden', q.length >= 2);
  if (q.length < 2) return;
  try {
    const rows = await api(`/api/staff/bookings/search?q=${encodeURIComponent(q)}`);
    const box = $('#search');
    box.replaceChildren(...rows.map((b) => bookingRow(b, { showDate: true })));
    if (!rows.length) box.innerHTML = '<p class="muted">Nessuna prenotazione trovata (ultimi 90 giorni e future).</p>';
  } catch (err) { toast(state.online ? err.message : 'Senza rete la ricerca non funziona'); }
}

// ---------------------------------------------------------------- scheda nuova/modifica

const sheet = $('#sheet');
const f = (id) => $('#bk-' + id);

function servicesFor(date) {
  // I servizi del giorno (con le chiusure) se li abbiamo, altrimenti quelli attivi.
  return state.days[date]?.services ?? state.services.filter((s) => s.active);
}

function fillServices(selected) {
  const date = f('date').value;
  const list = servicesFor(date);
  const sel = f('service');
  sel.replaceChildren(...list.map((s) => new Option(s.open === false ? `${s.name} (chiuso)` : s.name, s.id)));
  // Un servizio disattivato può restare su una vecchia prenotazione.
  if (selected && !list.some((s) => s.id === selected)) {
    const s = state.services.find((x) => x.id === selected);
    sel.add(new Option(s?.name ?? 'Servizio', selected));
  }
  if (selected) sel.value = selected;
  fillSlots();
}

function fillSlots() {
  const svc = servicesFor(f('date').value).find((s) => s.id === Number(f('service').value))
    ?? state.services.find((s) => s.id === Number(f('service').value));
  const box = f('slots');
  box.replaceChildren();
  for (const t of svc?.times ?? []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = t;
    b.classList.toggle('on', f('time').value === t);
    b.onclick = () => { f('time').value = t; fillSlots(); };
    box.append(b);
  }
}

function openSheet(b, defaults = {}) {
  editing = b;
  if (!state.online && !b) return toast('Senza rete non si possono aggiungere prenotazioni');
  f('err').textContent = '';
  f('title').textContent = b ? `Prenotazione di ${b.name}` : 'Nuova prenotazione';
  f('date').value = b?.date ?? day;
  // Oggi si propone il primo servizio non ancora finito (la sera, la cena).
  const now = new Date().toTimeString().slice(0, 5);
  const open = servicesFor(day).filter((s) => s.open !== false);
  const current = day === localDate() ? open.find((s) => (s.times?.at(-1) ?? '') >= now) : null;
  const firstService = defaults.serviceId ?? (current ?? open[0])?.id ?? state.services[0]?.id;
  f('time').value = b?.time ?? '';
  fillServices(b?.serviceId ?? firstService);
  if (!b) f('time').value = servicesFor(day).find((s) => s.id === Number(f('service').value))?.times?.[0] ?? '';
  fillSlots();
  f('party').value = b?.party ?? 2;
  f('name').value = b?.name ?? '';
  f('phone').value = b?.phone ?? '';
  f('table').value = b?.table ?? '';
  f('notes').value = b?.notes ?? '';
  $('#tables-list').replaceChildren(...state.tables.map((t) => new Option(`${t.seats} posti`, t.name)));

  f('status-box').classList.toggle('hidden', !b);
  f('log').replaceChildren();
  if (b) {
    f('status').textContent = STATUS[b.status].label;
    const acts = f('status-acts');
    acts.replaceChildren();
    for (const [to, label] of ACTIONS[b.status]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.onclick = () => setStatus(b, to, btn);
      acts.append(btn);
    }
    loadLog(b.id);
  }
  if (!sheet.open) sheet.showModal();
  if (!b) setTimeout(() => f('name').focus(), 50);
}

async function loadLog(id) {
  try {
    const { log } = await api(`/api/staff/bookings/${id}`);
    const box = f('log');
    box.innerHTML = '<strong>Storico</strong>';
    for (const l of log) {
      const row = document.createElement('div');
      const what = { request: 'richiesta online', create: 'inserita', edit: 'modificata', status: 'stato', call: 'telefonata' }[l.action] || l.action;
      row.textContent = `${parseDbDate(l.at).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${l.by || '—'} · ${what}${l.detail ? ': ' + l.detail : ''}`;
      box.append(row);
    }
  } catch { /* offline: niente storico */ }
}

f('date').addEventListener('change', () => fillServices(Number(f('service').value)));
f('service').addEventListener('change', () => {
  const svc = servicesFor(f('date').value).find((s) => s.id === Number(f('service').value));
  if (svc?.times?.length && !svc.times.includes(f('time').value)) f('time').value = svc.times[0];
  fillSlots();
});
f('time').addEventListener('input', fillSlots);
document.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
  f('party').value = Math.max(1, (Number.parseInt(f('party').value, 10) || 0) + Number(b.dataset.step));
}));
f('close').onclick = () => sheet.close();

async function save(force = false) {
  const body = {
    date: f('date').value, serviceId: Number(f('service').value), time: f('time').value,
    party: Number.parseInt(f('party').value, 10), name: f('name').value, phone: f('phone').value,
    table: f('table').value, notes: f('notes').value, force,
  };
  f('err').textContent = '';
  if (!state.online) return (f('err').textContent = 'Senza rete non si può salvare');
  try {
    const nb = editing
      ? await api(`/api/staff/bookings/${editing.id}`, { method: 'PUT', body })
      : await api('/api/staff/bookings', { method: 'POST', body });
    sheet.close();
    toast(editing ? 'Prenotazione salvata' : `${nb.name} · ${persons(nb.party)} alle ${nb.time} ✓`);
    if (nb.date !== day) goDay(nb.date);
    else await load();
  } catch (err) {
    if (err.data?.needsConfirm && confirm(err.message)) return save(true);
    if (!err.data?.needsConfirm) f('err').textContent = err.message;
  }
}

f('form').addEventListener('submit', (e) => { e.preventDefault(); save(); });
$('#add').onclick = () => openSheet(null);

// ---------------------------------------------------------------- notifiche delle nuove richieste

const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function b64ToBytes(b64) {
  const str = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(str, (c) => c.charCodeAt(0));
}

const currentSub = () => navigator.serviceWorker.ready.then((r) => r.pushManager.getSubscription()).catch(() => null);

function pushState(text, actions = []) {
  $('#push-box').classList.remove('hidden');
  $('#push-text').textContent = text;
  $('#push-acts').replaceChildren(...actions.map(([label, fn, cls = 'btn small']) => {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = label;
    b.onclick = fn;
    return b;
  }));
}

async function initPush() {
  if (!pushSupported) {
    if (isIOS && !standalone) {
      pushState('🔔 Per ricevere le nuove richieste come notifica su iPhone: tocca Condividi ⬆️ e poi "Aggiungi alla schermata Home", poi apri il libro da lì.');
    }
    return;
  }
  if (Notification.permission === 'denied') {
    return pushState('🔕 Le notifiche sono bloccate nelle impostazioni del browser: riattivale da lì per sapere quando arriva una richiesta.');
  }
  const sub = Notification.permission === 'granted' ? await currentSub() : null;
  const active = sub && (await api(`/api/staff/push?endpoint=${encodeURIComponent(sub.endpoint)}`).catch(() => ({}))).active;
  if (active) {
    api('/api/staff/push', { method: 'POST', body: sub.toJSON() }).catch(() => {}); // il browser a volte rinnova l'iscrizione
    pushState('🔔 Questo telefono riceve una notifica per ogni nuova richiesta e disdetta.', [
      ['Prova', testPush, 'btn ghost small'],
      ['Disattiva', disablePush, 'btn ghost small'],
    ]);
  } else {
    pushState('🔔 Vuoi una notifica su questo telefono quando arriva una richiesta di prenotazione?', [['Attiva le notifiche', enablePush]]);
  }
}

async function enablePush() {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return initPush();
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api('/api/vapid');
    const sub = (await reg.pushManager.getSubscription())
      || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) }));
    await api('/api/staff/push', { method: 'POST', body: sub.toJSON() });
    toast('Notifiche attive 🔔');
    testPush();
  } catch (err) {
    console.error(err);
    toast('Non sono riuscito ad attivare le notifiche');
  }
  initPush();
}

async function testPush() {
  const sub = await currentSub();
  if (sub) api('/api/staff/push/test', { method: 'POST', body: { endpoint: sub.endpoint } }).catch((err) => toast(err.message));
}

// Toglie solo l'iscrizione dello staff: sullo stesso telefono può esserci la tessera di un cliente con le sue notifiche.
async function disablePush() {
  const sub = await currentSub();
  if (sub) await api('/api/staff/push', { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {});
  toast('Notifiche del libro disattivate');
  initPush();
}

init();
