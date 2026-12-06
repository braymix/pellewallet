import { $, api, toast, parseDbDate, loadConfig, registerSW, t, tn, tm, locale, dayLabel, capitalize } from '/common.js';

// Libro delle prenotazioni per lo staff. Gli ultimi giorni scaricati restano sul telefono,
// così il libro si consulta anche senza rete (in sola lettura).
loadConfig().catch(() => {});
registerSW();

const CACHE_KEY = 'libro_cache';
const STATUS = {
  pending: { label: t('Da confermare'), cls: 'st-pending' },
  confirmed: { label: t('Confermata'), cls: 'st-confirmed' },
  arrived: { label: t('Arrivati'), cls: 'st-arrived' },
  noshow: { label: t('Non venuti'), cls: 'st-noshow' },
  cancelled: { label: t('Disdetta'), cls: 'st-off' },
  rejected: { label: t('Rifiutata'), cls: 'st-off' },
};
// Azioni proposte per ogni stato, nell'ordine in cui servono di più.
const ACTIONS = {
  pending: [['confirmed', t('✓ Conferma')], ['rejected', t('✕ Rifiuta')]],
  confirmed: [['arrived', t('✓ Arrivati')], ['noshow', t('Non venuti')], ['cancelled', t('Disdici')], ['pending', t('Rimetti in attesa')]],
  arrived: [['confirmed', t('Annulla arrivo')]],
  noshow: [['arrived', t('Sono arrivati')], ['confirmed', t('Rimetti confermata')]],
  cancelled: [['confirmed', t('Rimetti confermata')]],
  rejected: [['confirmed', t('Conferma lo stesso')]],
};
const ACTIVE = ['pending', 'confirmed', 'arrived'];

const localDate = (d = new Date()) => d.toLocaleDateString('en-CA');
function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dayName = (date, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Date(date + 'T12:00:00Z').toLocaleDateString(locale, { ...opts, timeZone: 'UTC' });
const persons = (n) => tn(n, '1 persona', '{n} persone');
// Nomi dei giorni da lunedì (il 1° gennaio 2024 era lunedì).
$('#lcal-head').replaceChildren(...Array.from({ length: 7 }, (_, i) => Object.assign(document.createElement('span'), {
  textContent: new Date(Date.UTC(2024, 0, 1 + i)).toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' }),
})));

function loadCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || null; } catch { return null; }
}
function saveCache() {
  // Sul telefono teniamo al massimo 60 giorni, dalla settimana scorsa in poi.
  const keep = Object.keys(state.days).filter((d) => d >= addDays(localDate(), -7)).sort().slice(0, 60);
  const days = Object.fromEntries(keep.map((d) => [d, state.days[d]]));
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ...state, days, online: undefined })); } catch { /* spazio finito */ }
}

const state = { days: {}, pending: [], toCall: [], services: [], tables: [], online: true, ...loadCache() };
let day = new URLSearchParams(location.search).get('d') || localDate();
let month = day.slice(0, 7);
let editing = null;
const VIEWS = ['calendario', 'giorno', 'dafare', 'cerca'];
let view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1)
  : new URLSearchParams(location.search).get('d') ? 'giorno' : localStorage.getItem('libro_view') || 'calendario';

// ---------------------------------------------------------------- accesso

async function init() {
  let sess = null;
  try { sess = await api('/api/session'); } catch { /* offline: si usa ciò che è salvato */ }
  if (sess && !sess.role) {
    localStorage.removeItem(CACHE_KEY);
    $('#login').classList.remove('hidden');
    return $('#pin').focus();
  }
  if (sess?.staffName) $('#who').textContent = `${t('Prenotazioni')} · ${t(sess.staffName)}`;
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#add').classList.remove('hidden');
  $('#tabbar').classList.remove('hidden');
  setView(view);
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

const daysInMonth = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();

async function load() {
  // Nel calendario si scarica tutto il mese, altrimenti il giorno e la settimana dopo.
  const [from, days] = view === 'calendario' ? [`${month}-01`, daysInMonth(month)] : [day, 7];
  try {
    const r = await api(`/api/staff/bookings?from=${from}&days=${days}`);
    for (const p of r.plans) {
      state.days[p.date] = { services: p.services, specials: p.specials ?? [], bookings: r.bookings.filter((b) => b.date === p.date), at: Date.now() };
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

function setView(v) {
  view = v;
  localStorage.setItem('libro_view', v);
  for (const sec of document.querySelectorAll('.view')) sec.classList.toggle('hidden', sec.dataset.view !== v);
  for (const b of document.querySelectorAll('#tabbar [data-go]')) b.classList.toggle('active', b.dataset.go === v);
  $('#add').classList.toggle('hidden', !['calendario', 'giorno'].includes(v));
  const q = v === 'giorno' && day !== localDate() ? `?d=${day}` : '';
  history.replaceState(null, '', `/libro${q}#${v}`);
  scrollTo(0, 0);
  render();
  load();
  if (v === 'cerca') $('#q').focus();
}
for (const b of document.querySelectorAll('#tabbar [data-go]')) b.onclick = () => setView(b.dataset.go);

function goDay(d) {
  day = d;
  month = d.slice(0, 7);
  setView('giorno');
}
function goMonth(n) {
  const [y, m] = month.split('-').map(Number);
  month = new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
  render();
  load();
}
$('#prev').onclick = () => goDay(addDays(day, -1));
$('#next').onclick = () => goDay(addDays(day, 1));
$('#today').onclick = () => goDay(localDate());
$('#to-cal').onclick = () => { month = day.slice(0, 7); setView('calendario'); };
$('#m-prev').onclick = () => goMonth(-1);
$('#m-next').onclick = () => goMonth(1);
$('#day-pick').addEventListener('change', (e) => e.target.value && goDay(e.target.value));
$('#print').onclick = () => print();

// ---------------------------------------------------------------- disegno

const active = (list) => list.filter((b) => ACTIVE.includes(b.status));
const covers = (list) => list.reduce((n, b) => n + b.party, 0);
const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text !== undefined ? { textContent: text } : {});

function render() {
  const data = view === 'calendario' ? state.days[`${month}-01`] : state.days[day];
  const off = $('#offline');
  off.classList.toggle('hidden', state.online);
  if (!state.online) {
    off.textContent = data
      ? t('📴 Sei senza rete: dati aggiornati alle {time}. Le modifiche si fanno quando torna la connessione.', { time: new Date(data.at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) })
      : t('📴 Sei senza rete e questi giorni non sono salvati sul telefono.');
  }
  renderTodo();
  if (view === 'calendario') renderCalendar();
  if (view === 'giorno') renderDay();
}

// Lettere per distinguere i servizi nelle caselle del calendario (P pranzo, C cena…).
function shortNames() {
  const out = {};
  const name = (s) => t(s.name);
  for (const s of state.services) {
    let n = 1;
    while (n < name(s).length && state.services.some((o) => o !== s && name(o).slice(0, n).toUpperCase() === name(s).slice(0, n).toUpperCase())) n++;
    out[s.id] = name(s).slice(0, n).toUpperCase();
  }
  return out;
}

function renderCalendar() {
  const [y, m] = month.split('-').map(Number);
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  $('#m-label').textContent = capitalize(label);
  const short = shortNames();
  const todayDate = localDate();
  const grid = $('#lcal');
  grid.replaceChildren();
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // lunedì per primo
  for (let i = 0; i < lead; i++) grid.append(el('span'));
  for (let n = 1; n <= daysInMonth(month); n++) {
    const date = `${month}-${String(n).padStart(2, '0')}`;
    const data = state.days[date];
    const cell = el('button', 'lc');
    cell.type = 'button';
    cell.classList.toggle('today', date === todayDate);
    cell.classList.toggle('past', date < todayDate);
    cell.append(el('span', 'n', String(n)));
    if (data) {
      if (!data.services.some((s) => s.open)) cell.classList.add('closed');
      if (data.specials?.length) cell.append(el('span', 'star', '★'));
      const pend = data.bookings.filter((b) => b.status === 'pending').length;
      if (pend) cell.append(el('i', 'pend', String(pend)));
      for (const s of data.services) {
        const c = covers(active(data.bookings.filter((b) => b.serviceId === s.id)));
        if (!c) continue;
        const ratio = s.capacity ? c / s.capacity : 1;
        cell.append(el('span', `sv${ratio >= 1 ? ' full' : ratio >= 0.7 ? ' busy' : ''}`, `${short[s.id]} ${c}`));
      }
    }
    cell.onclick = () => goDay(date);
    grid.append(cell);
  }
  const names = state.services.filter((s) => s.active).map((s) => `${short[s.id]} ${t(s.name).toLowerCase()}`).join(' · ');
  $('#lcal-legend').innerHTML = '';
  $('#lcal-legend').append(
    el('span', '', t('{names} (coperti)', { names })),
    el('span', 'lg busy', t('quasi pieno')), el('span', 'lg full', t('pieno')),
    el('span', 'lg pendlg', t('da confermare')), el('span', '', t('★ speciale')),
  );
}

function renderDay() {
  const td = localDate();
  const rel = day === td ? t('Oggi') + ' · ' : day === addDays(td, 1) ? t('Domani') + ' · ' : day === addDays(td, -1) ? t('Ieri') + ' · ' : '';
  $('#day-label').textContent = capitalize(rel + dayName(day));
  $('#print-title').textContent = t('Prenotazioni di {day}', { day: dayName(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) });
  $('#day-pick').value = day;

  const data = state.days[day];
  const box = $('#services');
  box.replaceChildren();
  $('#day-special').replaceChildren(...(data?.specials ?? []).map((x) => {
    const svc = state.services.find((s) => s.id === x.serviceId)?.name;
    return el('div', 'special-banner', `⭐ ${x.title}${svc ? ` · ${t(svc)}` : ''}`);
  }));
  if (!data) return;
  if (!data.services.length) box.append(el('p', 'muted center', t('Nessun servizio configurato: chiedi ai proprietari.')));
  for (const s of data.services) {
    const list = data.bookings.filter((b) => b.serviceId === s.id);
    const act = active(list);
    const inactive = list.filter((b) => !ACTIVE.includes(b.status));
    const confirmed = covers(act.filter((b) => b.status !== 'pending'));
    const waiting = covers(act.filter((b) => b.status === 'pending'));

    const panel = el('section', 'panel svc');
    panel.innerHTML = `<div class="svc-head"><h2></h2><span class="svc-num"></span><button class="btn ghost small no-print">＋</button></div>
      <div class="bar cover-bar"><i></i><i class="wait"></i></div><p class="muted small" style="margin:0"></p><div class="list"></div>`;
    panel.querySelector('h2').textContent = t(s.name);
    panel.querySelector('.svc-num').textContent = s.open ? t('{n} / {cap} coperti', { n: confirmed + waiting, cap: s.capacity }) : t('Chiuso');
    panel.querySelector('button').onclick = () => openSheet(null, { serviceId: s.id });
    panel.querySelector('p').textContent = s.open
      ? [act.length > 0 && tn(act.length, '1 tavolo', '{n} tavoli'), waiting && tn(waiting, '1 coperto da confermare', '{n} coperti da confermare'), s.note].filter(Boolean).join(' · ')
      : `${s.note ?? ''}${list.length ? ' ' + t('Ci sono prenotazioni anche se è chiuso!') : ''}`;
    const cap = Math.max(s.capacity, confirmed + waiting, 1);
    const [barOk, barWait] = panel.querySelectorAll('.cover-bar i');
    barOk.style.width = `${(confirmed / cap) * 100}%`;
    barWait.style.width = `${(waiting / cap) * 100}%`;
    panel.querySelector('.cover-bar').classList.toggle('over', confirmed + waiting > s.capacity);

    const lb = panel.querySelector('.list');
    if (!act.length) lb.append(el('p', 'muted small', t('Nessuna prenotazione.')));
    // Un blocco per orario: a sinistra l'ora e le persone, a destra un riquadro per tavolo.
    for (const time of [...new Set(act.map((b) => b.time))].sort()) {
      const at = act.filter((b) => b.time === time);
      const row = el('div', 'slot-row');
      const st = el('div', 'slot-time', time);
      st.append(el('small', '', t('{n} pers.', { n: covers(at) })));
      const tiles = el('div', 'tiles');
      tiles.append(...at.map(tile));
      row.append(st, tiles);
      lb.append(row);
    }
    if (inactive.length) {
      const det = el('details', 'no-print');
      det.append(el('summary', 'muted small', t('Disdette, rifiutate e non venuti ({n})', { n: inactive.length })));
      const tiles = el('div', 'tiles');
      tiles.style.marginTop = '8px';
      tiles.append(...inactive.map(tile));
      det.append(tiles);
      lb.append(det);
    }
    box.append(panel);
  }
}

// Un tavolo prenotato: nome, persone, tavolo; il colore dice lo stato. Si tocca per aprirlo.
function tile(b) {
  const box = el('div', `tile tile-${b.status}`);
  const top = el('div', 'tile-top');
  top.append(el('span', 'tile-name', b.name), el('span', 'tile-pax', `👥 ${b.party}`));
  box.append(top);
  const meta = [b.table && `🪑 ${b.table}`, b.source === 'online' && `🌐 ${t('online')}`, b.status !== 'confirmed' && STATUS[b.status].label].filter(Boolean);
  if (meta.length) box.append(el('div', 'tile-meta', meta.join(' · ')));
  if (b.notes) box.append(el('div', 'tile-note', `📝 ${b.notes}`));
  box.onclick = () => openSheet(b);
  if (b.status === 'confirmed' && b.date <= localDate()) {
    const ok = el('button', 'tile-ok no-print', '✓');
    ok.type = 'button';
    ok.title = t('Sono arrivati');
    ok.setAttribute('aria-label', t('{name}: sono arrivati', { name: b.name }));
    ok.onclick = (e) => { e.stopPropagation(); setStatus(b, 'arrived', ok); };
    box.append(ok);
  }
  return box;
}

function renderTodo() {
  // Richieste in attesa (di tutti i giorni); quelle dei prossimi giorni si confermano con la telefonata.
  const calling = new Set(state.toCall.map((b) => b.id));
  const pending = state.pending.filter((b) => !calling.has(b.id));
  $('#pending-box').classList.toggle('hidden', !pending.length);
  $('#pending').replaceChildren(...pending.map((b) => bookingRow(b, { showDate: true })));
  renderCalls();
  const n = pending.length + state.toCall.length;
  $('#todo-empty').classList.toggle('hidden', n > 0);
  $('#todo-count').classList.toggle('hidden', !n);
  $('#todo-count').textContent = n;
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
    showDate && `📅 ${dayName(b.date, { weekday: 'short', day: 'numeric', month: 'short' })}${svc ? ' · ' + t(svc) : ''}`,
    `👥 ${persons(b.party)}`,
    b.table && `🪑 ${b.table}`,
    b.source === 'online' && `🌐 ${t('online')}`,
    b.calledAt && t('☎️ confermata al telefono'),
  ].filter(Boolean);
  for (const bit of bits) meta.append(Object.assign(document.createElement('span'), { textContent: bit }));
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
    : b.status === 'confirmed' && b.date <= localDate() ? [['arrived', t('✓ Arrivati')]] : [];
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
  $('#call-hint').textContent = tn(days, 'Prenotazioni online di oggi e domani: chiamale per confermare.', 'Prenotazioni online da oggi ai prossimi {n} giorni: chiamale per confermare.')
    + ' ' + t('Escono dalla lista quando le confermate.');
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
    mk(t('✓ Ha confermato'), 'btn small', (btn) => callOutcome(b, 'confirmed', btn));
    mk(t('Non risponde'), 'btn ghost small', (btn) => callOutcome(b, 'noanswer', btn));
    mk(t('Disdice'), 'btn danger small', (btn) => setStatus(b, 'cancelled', btn));
    if (b.callAttempts) {
      const last = parseDbDate(b.lastCallAt).toLocaleString(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
      el.querySelector('.meta').append(Object.assign(document.createElement('span'), {
        textContent: tn(b.callAttempts, '🔁 non ha risposto 1 volta (ultima {last})', '🔁 non ha risposto {n} volte (ultima {last})', { last }),
      }));
    }
    return el;
  }));
}

async function callOutcome(b, outcome, button) {
  if (!state.online) return toast(t('Senza rete non si può modificare'));
  button.disabled = true;
  try {
    await api(`/api/staff/bookings/${b.id}/call`, { method: 'POST', body: { outcome } });
    toast(outcome === 'confirmed' ? t('{name}: confermata ✓', { name: b.name }) : t('{name}: riproviamo più tardi', { name: b.name }));
    await load();
  } catch (err) {
    toast(err.message);
    button.disabled = false;
  }
}

$('#call-copy').onclick = async () => {
  const text = state.toCall.map((b) => `${when(b)} · ${b.name} (${b.party}) · ${b.phone}`).join('\n');
  try { await navigator.clipboard.writeText(text); toast(t('Elenco copiato')); }
  catch { prompt(t('Elenco da chiamare:'), text); }
};

async function setStatus(b, status, button, force = false) {
  if (!state.online) return toast(t('Senza rete non si può modificare'));
  let reason = '';
  if (!force && ['rejected', 'cancelled'].includes(status)) {
    const q = status === 'rejected' ? t('Rifiutare la prenotazione di {name}?', { name: b.name }) : t('Disdire la prenotazione di {name}?', { name: b.name });
    const r = prompt(`${q}\n\n${b.customerId ? t('Motivo (facoltativo, lo legge il cliente):') : t('Motivo (facoltativo):')}`, '');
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
  if (q.length < 2) return;
  try {
    const rows = await api(`/api/staff/bookings/search?q=${encodeURIComponent(q)}`);
    const box = $('#search');
    box.replaceChildren(...rows.map((b) => bookingRow(b, { showDate: true })));
    if (!rows.length) box.append(el('p', 'muted', t('Nessuna prenotazione trovata (ultimi 90 giorni e future).')));
  } catch (err) { toast(state.online ? err.message : t('Senza rete la ricerca non funziona')); }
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
  sel.replaceChildren(...list.map((s) => new Option(s.open === false ? t('{service} (chiuso)', { service: t(s.name) }) : t(s.name), s.id)));
  // Un servizio disattivato può restare su una vecchia prenotazione.
  if (selected && !list.some((s) => s.id === selected)) {
    const s = state.services.find((x) => x.id === selected);
    sel.add(new Option(s?.name ? t(s.name) : t('Servizio'), selected));
  }
  if (selected) sel.value = selected;
  fillSlots();
}

function fillSlots() {
  const svc = servicesFor(f('date').value).find((s) => s.id === Number(f('service').value))
    ?? state.services.find((s) => s.id === Number(f('service').value));
  const box = f('slots');
  box.replaceChildren();
  for (const time of svc?.times ?? []) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = time;
    b.classList.toggle('on', f('time').value === time);
    b.onclick = () => { f('time').value = time; fillSlots(); };
    box.append(b);
  }
}

function openSheet(b, defaults = {}) {
  editing = b;
  if (!state.online && !b) return toast(t('Senza rete non si possono aggiungere prenotazioni'));
  f('err').textContent = '';
  f('title').textContent = b ? t('Prenotazione di {name}', { name: b.name }) : t('Nuova prenotazione');
  f('call').classList.toggle('hidden', !b?.phone);
  if (b?.phone) { f('call').href = `tel:${b.phone.replace(/\s/g, '')}`; f('call').textContent = t('📞 Chiama {phone}', { phone: b.phone }); }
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
  $('#tables-list').replaceChildren(...state.tables.map((tb) => new Option(tn(tb.seats, '1 posto', '{n} posti'), tb.name)));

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
    box.replaceChildren(el('strong', '', t('Storico')));
    for (const l of log) {
      const row = document.createElement('div');
      const what = { request: t('richiesta online'), create: t('inserita'), edit: t('modificata'), status: t('stato'), call: t('telefonata') }[l.action] || l.action;
      row.textContent = `${parseDbDate(l.at).toLocaleString(locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${l.by ? t(l.by) : '—'} · ${what}${l.detail ? ': ' + tm(l.detail) : ''}`;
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
  if (!state.online) return (f('err').textContent = t('Senza rete non si può salvare'));
  try {
    const nb = editing
      ? await api(`/api/staff/bookings/${editing.id}`, { method: 'PUT', body })
      : await api('/api/staff/bookings', { method: 'POST', body });
    sheet.close();
    toast(editing ? t('Prenotazione salvata') : `${nb.name} · ${t('{people} alle {time}', { people: persons(nb.party), time: nb.time })} ✓`);
    if (nb.date !== day || view !== 'giorno') goDay(nb.date);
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
      pushState(t('🔔 Per ricevere le nuove richieste come notifica su iPhone: tocca Condividi ⬆️ e poi "Aggiungi alla schermata Home", poi apri il libro da lì.'));
    }
    return;
  }
  if (Notification.permission === 'denied') {
    return pushState(t('🔕 Le notifiche sono bloccate nelle impostazioni del browser: riattivale da lì per sapere quando arriva una richiesta.'));
  }
  const sub = Notification.permission === 'granted' ? await currentSub() : null;
  const active = sub && (await api(`/api/staff/push?endpoint=${encodeURIComponent(sub.endpoint)}`).catch(() => ({}))).active;
  if (active) {
    api('/api/staff/push', { method: 'POST', body: sub.toJSON() }).catch(() => {}); // il browser a volte rinnova l'iscrizione
    pushState(t('🔔 Questo telefono riceve una notifica per ogni nuova richiesta e disdetta.'), [
      [t('Prova'), testPush, 'btn ghost small'],
      [t('Disattiva'), disablePush, 'btn ghost small'],
    ]);
  } else {
    pushState(t('🔔 Vuoi una notifica su questo telefono quando arriva una richiesta di prenotazione?'), [[t('Attiva le notifiche'), enablePush]]);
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
    toast(t('Notifiche attive 🔔'));
    testPush();
  } catch (err) {
    console.error(err);
    toast(t('Non sono riuscito ad attivare le notifiche'));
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
  toast(t('Notifiche del libro disattivate'));
  initPush();
}

init();
