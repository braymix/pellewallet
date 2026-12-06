import { $, api, toast, loadConfig, registerSW, calendarButtons, t, tn, locale, dayLabel, capitalize as cap } from '/common.js';

registerSW();
const cfg = loadConfig();

// Chi ha la tessera prenota con i suoi dati e riceve la conferma come notifica.
const cardToken = localStorage.getItem('pw_token');
const BOOKINGS_KEY = 'pw_bookings';
const STATUS = {
  pending: t('⏳ In attesa di conferma'),
  confirmed: t('✅ Confermata'),
  arrived: t('🙂 Grazie della visita'),
  noshow: t('Non vi abbiamo visto'),
  cancelled: t('Disdetta'),
  rejected: t('❌ Non disponibile'),
};

// Nomi dei giorni da lunedì (il 1° gennaio 2024 era lunedì), nella lingua della pagina.
const DOW = Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + i)).toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' }));
function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dayName = (date) => dayLabel(date);
const persons = (n) => tn(n, '1 persona', '{n} persone');

let info = null;
let month = null; // "YYYY-MM-01"
let picked = { date: null, serviceId: null, service: '', time: null };

function savedTokens() {
  try { return JSON.parse(localStorage.getItem(BOOKINGS_KEY)) || []; } catch { return []; }
}
function rememberToken(t) {
  try { localStorage.setItem(BOOKINGS_KEY, JSON.stringify([t, ...savedTokens().filter((x) => x !== t)].slice(0, 20))); } catch { /* niente */ }
}

const party = () => Number.parseInt($('#party').value, 10) || 2;

// Da una notifica o dal menù: /prenota?d=giorno&s=servizio apre direttamente quella giornata.
const params = new URLSearchParams(location.search);
const wantedDate = /^\d{4}-\d{2}-\d{2}$/.test(params.get('d') || '') ? params.get('d') : null;
const wantedService = Number(params.get('s')) || null;

async function init() {
  // Link ricevuto dopo una richiesta: /prenota?r=token
  const r = params.get('r');
  if (r && /^[\w-]{20,64}$/.test(r)) { rememberToken(r); history.replaceState(null, '', '/prenota'); }

  if (cardToken) {
    $('#back').classList.remove('hidden');
    $('#privacy-row').classList.add('hidden');
    api('/api/me', { token: cardToken }).then((me) => {
      $('#name').value ||= me.name;
      if (me.email) $('#email').value ||= me.email;
    }).catch(() => {});
  }

  info = await api('/api/booking/info');
  await loadMine();
  if (!info.enabled) {
    $('#closed').classList.remove('hidden');
    if (info.phone) $('#closed-phone').textContent = ' ' + t('Chiamaci al {phone}, ti aspettiamo!', { phone: info.phone });
    return;
  }
  $('#flow').classList.remove('hidden');
  $('#party-hint').textContent = tn(info.maxPartyOnline, 'Online fino a 1 persona.', 'Online fino a {n} persone.')
    + (info.phone ? ' ' + t('Per gruppi più grandi chiamaci al {phone}.', { phone: info.phone }) : '');
  month = info.today.slice(0, 8) + '01';
  if (wantedDate && wantedDate >= info.today && wantedDate <= info.lastDay) {
    month = wantedDate.slice(0, 8) + '01';
    picked = { date: wantedDate };
    await Promise.all([loadDay(wantedDate), loadMonth()]);
    // Si scorre quando tutto è caricato, altrimenti la pagina si allunga e il punto giusto scappa.
    const target = wantedService && document.getElementById(`svc-${wantedService}`);
    (target || $('#day-box')).scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  loadMonth();
}

// ---------------------------------------------------------------- persone e calendario

document.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
  $('#party').value = Math.min(info.maxPartyOnline, Math.max(1, party() + Number(b.dataset.step)));
  refreshAll();
}));
$('#party').addEventListener('change', () => {
  $('#party').value = Math.min(info.maxPartyOnline, Math.max(1, party()));
  refreshAll();
});

function refreshAll() {
  loadMonth();
  if (picked.date) loadDay(picked.date);
}

function monthAdd(m, n) {
  const d = new Date(m + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
$('#m-prev').onclick = () => { month = monthAdd(month, -1); loadMonth(); };
$('#m-next').onclick = () => { month = monthAdd(month, 1); loadMonth(); };

async function loadMonth() {
  const first = new Date(month + 'T00:00:00Z');
  const daysInMonth = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  $('#m-label').textContent = first.toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  $('#m-prev').disabled = month <= info.today.slice(0, 8) + '01';
  $('#m-next').disabled = monthAdd(month, 1) > info.lastDay;

  const days = await api(`/api/booking/calendar?from=${month}&days=${daysInMonth}&party=${party()}`);
  const cal = $('#cal');
  cal.replaceChildren(...DOW.map((d) => Object.assign(document.createElement('div'), { className: 'dow', textContent: d })));
  for (let i = 0; i < (first.getUTCDay() + 6) % 7; i++) cal.append(document.createElement('div'));
  for (const d of days) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = Number(d.date.slice(8));
    b.className = d.status + (d.special ? ' special' : '');
    b.disabled = !['free', 'few'].includes(d.status);
    b.classList.toggle('sel', d.date === picked.date);
    b.setAttribute('aria-label', `${dayName(d.date)}: ${{ free: t('posti liberi'), few: t('pochi posti'), full: t('pieno'), closed: t('chiuso'), out: t('non prenotabile') }[d.status]}`);
    b.onclick = () => { picked = { date: d.date }; loadMonth(); loadDay(d.date); };
    cal.append(b);
  }
}

// ---------------------------------------------------------------- orari del giorno

async function loadDay(date) {
  const services = await api(`/api/booking/day?date=${date}&party=${party()}`);
  $('#day-box').classList.remove('hidden');
  $('#day-label').textContent = cap(dayName(date));
  const box = $('#day');
  box.replaceChildren();
  if (!services.length) box.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: t('Quel giorno siamo chiusi.') }));
  else {
    const menu = document.createElement('a');
    menu.className = 'small';
    menu.href = `/menu?d=${date}`;
    menu.textContent = t('🍽 Vedi il menù di questo giorno');
    box.append(menu);
  }
  for (const s of services) {
    const h = document.createElement('h3');
    h.textContent = t(s.name);
    h.id = `svc-${s.id}`;
    h.style.marginTop = '10px';
    if (s.special) {
      const sp = document.createElement('div');
      sp.className = 'special-banner';
      sp.innerHTML = '<img alt="" class="hidden"><div><span class="tag"></span> <strong></strong><div class="small"></div></div>';
      sp.querySelector('.tag').textContent = t('⭐ Giornata speciale');
      if (s.special.photo) { sp.querySelector('img').src = s.special.photo; sp.querySelector('img').classList.remove('hidden'); }
      sp.querySelector('strong').textContent = s.special.title;
      sp.querySelector('.small').textContent = s.special.description ?? '';
      box.append(h, sp);
    }
    const slots = document.createElement('div');
    slots.className = 'slots';
    for (const sl of s.slots) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = sl.time;
      b.disabled = !sl.free;
      b.classList.toggle('on', picked.serviceId === s.id && picked.time === sl.time);
      b.onclick = () => pick(date, s, sl.time);
      slots.append(b);
    }
    if (!s.special) box.append(h);
    if (s.note && !s.special) box.append(Object.assign(document.createElement('p'), { className: 'muted small', textContent: s.note }));
    box.append(slots);
    if (!s.slots.some((x) => x.free)) box.append(Object.assign(document.createElement('p'), { className: 'muted small', textContent: t('{service}: tutto pieno per {people}.', { service: t(s.name), people: persons(party()) }) }));
  }
  // Se l'orario scelto non è più libero (es. cambiate le persone), si riparte dalla scelta.
  const still = services.find((s) => s.id === picked.serviceId)?.slots.find((x) => x.time === picked.time)?.free;
  if (picked.time && !still) { picked = { date }; $('#form').classList.add('hidden'); }
  if (picked.time) updateSummary();
}

function pick(date, service, time) {
  picked = { date, serviceId: service.id, service: service.name, time };
  loadDay(date);
  $('#form').classList.remove('hidden');
  updateSummary();
  $('#form').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function updateSummary() {
  $('#summary').textContent = `${cap(dayName(picked.date))} · ${t('{service} alle {time}', { service: t(picked.service), time: picked.time })} · ${persons(party())}`;
}

// ---------------------------------------------------------------- invio

$('#form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.submitter ?? $('#form button');
  $('#err').textContent = '';
  if (!$('#name').value.trim()) return ($('#err').textContent = t('Scrivi il tuo nome 🙂'));
  if (($('#phone').value.match(/\d/g) || []).length < 6) return ($('#err').textContent = t('Lasciaci un numero di telefono'));
  if (!cardToken && !$('#privacy').checked) return ($('#err').textContent = t("Serve la spunta sull'informativa privacy"));
  btn.disabled = true;
  try {
    const b = await api('/api/booking', { token: cardToken, method: 'POST', body: {
      date: picked.date, serviceId: picked.serviceId, time: picked.time, party: party(),
      name: $('#name').value, phone: $('#phone').value, email: $('#email').value, notes: $('#notes').value, privacy: true,
    }});
    rememberToken(b.token);
    $('#notes').value = '';
    picked = { date: null };
    $('#form').classList.add('hidden');
    $('#day-box').classList.add('hidden');
    toast(t('Richiesta inviata! Ti confermiamo il prima possibile 📅'), 4000);
    await loadMine();
    loadMonth();
    scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    $('#err').textContent = err.message;
    if (err.status === 409 && picked.date) loadDay(picked.date);
  }
  btn.disabled = false;
});

// ---------------------------------------------------------------- le mie prenotazioni

async function loadMine() {
  const tokens = savedTokens();
  if (!tokens.length && !cardToken) return;
  const rows = await api(`/api/booking/mine?t=${tokens.join(',')}`, { token: cardToken }).catch(() => []);
  $('#mine-box').classList.toggle('hidden', !rows.length);
  const box = $('#mine');
  box.replaceChildren();
  const { businessName } = await cfg;
  for (const b of rows) {
    const el = document.createElement('div');
    el.className = 'op' + (['cancelled', 'rejected'].includes(b.status) ? ' voided' : '');
    el.innerHTML = '<div><div><strong></strong></div><div class="muted small"></div><div class="small"></div></div><div></div>';
    el.querySelector('strong').textContent = cap(t('{day} alle {time}', { day: dayName(b.date), time: b.time }));
    el.querySelector('.muted').textContent = `${t(b.service)} · ${persons(b.party)} · ${t('a nome {name}', { name: b.name })}`;
    el.querySelector('.small:not(.muted)').textContent = STATUS[b.status] + (b.status === 'rejected' && info?.phone ? ' · ' + t('chiamaci al {phone}', { phone: info.phone }) : '');
    if (b.canCancel) {
      el.style.display = 'block';
      el.lastChild.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px';
      el.lastChild.append(...calendarButtons(b, businessName));
      const c = document.createElement('button');
      c.className = 'btn ghost small';
      c.textContent = t('Disdici');
      c.onclick = async () => {
        if (!confirm(t('Disdire la prenotazione di {day} alle {time}?', { day: dayName(b.date), time: b.time }))) return;
        try {
          await api(`/api/booking/${b.token}/cancel`, { method: 'POST' });
          toast(t('Prenotazione disdetta. Grazie di averci avvisato!'));
          loadMine();
          if (info.enabled) loadMonth();
        } catch (err) { toast(err.message); }
      };
      el.lastChild.append(c);
    }
    box.append(el);
  }
}

init();
