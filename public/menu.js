import { $, api, loadConfig, registerSW } from '/common.js';

registerSW();
loadConfig();
if (localStorage.getItem('pw_token')) $('#back').classList.remove('hidden');

const euro = (cents) => (cents / 100).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
const dayName = (date, opts = { weekday: 'long', day: 'numeric', month: 'long' }) =>
  new Date(date + 'T12:00:00Z').toLocaleDateString('it-IT', { ...opts, timeZone: 'UTC' });
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text !== undefined ? { textContent: text } : {});
const bookUrl = (date, serviceId) => `/prenota?d=${date}${serviceId ? `&s=${serviceId}` : ''}`;

let day = new URLSearchParams(location.search).get('d');
let todayDate = null;

async function load() {
  const r = await api(`/api/menus${day ? `?date=${day}` : ''}`);
  day = r.date;
  todayDate = r.today;
  history.replaceState(null, '', day === r.today ? '/menu' : `/menu?d=${day}`);
  const rel = day === r.today ? 'Oggi · ' : day === addDays(r.today, 1) ? 'Domani · ' : '';
  $('#day-label').textContent = cap(rel + dayName(day));
  $('#day-pick').value = day;
  $('#day-pick').min = r.today;
  $('#prev').disabled = day <= r.today;
  $('#book').href = bookUrl(day);
  renderSpecials(r.specials);
  renderDay(r.services);
}

function renderSpecials(list) {
  $('#specials-box').classList.toggle('hidden', !list.length);
  $('#specials').replaceChildren(...list.map((sd) => {
    // Tocco sulla riga: si apre il menù di quel giorno qui sopra.
    const row = Object.assign(el('a', 'special-mini'), { href: `/menu?d=${sd.date}` });
    const thumb = el('span', 'thumb', sd.photo ? '' : '⭐');
    if (sd.photo) thumb.append(Object.assign(el('img'), { src: sd.photo, alt: '', loading: 'lazy' }));
    const txt = el('span', 'txt');
    txt.append(el('strong', '', sd.title), el('span', 'when', `${cap(dayName(sd.date, { weekday: 'short', day: 'numeric', month: 'short' }))}${sd.service ? ' · ' + sd.service : ''}`));
    row.append(thumb, txt, el('span', 'go', 'Menù ›'));
    row.onclick = (e) => { e.preventDefault(); day = sd.date; if (sd.serviceId) picked = String(sd.serviceId); load().then(() => $('.daybar').scrollIntoView({ behavior: 'smooth' })); };
    return row;
  }));
}

// Un menù alla volta: se nel giorno ce n'è più di uno (pranzo e cena, o due menù dello stesso servizio)
// in alto compaiono i pulsanti per passare dall'uno all'altro.
let picked = new URLSearchParams(location.search).get('s'); // "servizio" o "servizio-menù"

function renderDay(services) {
  const box = $('#services');
  box.replaceChildren();
  const entries = services.filter((s) => s.menus.length || s.special).flatMap((s) =>
    (s.menus.length ? s.menus : [null]).map((m) => ({ s, m, key: m ? `${s.service.id}-${m.id}` : `${s.service.id}` })));
  if (!entries.length) {
    box.append(el('p', 'muted center', 'Il menù di questo giorno non è ancora pubblicato. Chiedi pure a noi!'));
    return;
  }
  const many = (s) => entries.filter((e) => e.s === s).length > 1;
  let cur = entries.find((e) => e.key === picked) ?? entries.find((e) => picked && e.key.split('-')[0] === picked.split('-')[0]);
  // Oggi dopo le 15 si parte dalla cena (l'ultimo servizio), altrimenti dal primo.
  if (!cur) cur = day === todayDate && new Date().getHours() >= 15 ? entries.find((e) => e.s === entries.at(-1).s) : entries[0];

  if (entries.length > 1) {
    const tabs = el('div', 'tabs menu-tabs');
    for (const e of entries) {
      const b = el('button', e === cur ? 'active' : '', many(e.s) ? `${e.s.service.name} · ${e.m.title}` : e.s.service.name);
      b.type = 'button';
      if (e.s.special) b.prepend('⭐ ');
      b.onclick = () => { picked = e.key; renderDay(services); };
      tabs.append(b);
    }
    box.append(tabs);
  }

  const { s, m } = cur;
  const sec = el('section', 'panel');
  sec.append(el('h2', '', s.service.name));
  if (s.special) {
    const sp = el('div', 'notice');
    sp.style.marginBottom = '12px';
    sp.append(el('strong', '', `⭐ ${s.special.title}`));
    if (s.special.description) sp.append(el('div', 'small', s.special.description));
    sec.append(sp);
  }
  if (m) sec.append(menuBlock(m));
  const book = Object.assign(el('a', 'btn secondary small', `📅 Prenota ${s.service.name.toLowerCase()}`), { href: bookUrl(day, s.service.id) });
  book.style.marginTop = '10px';
  sec.append(book);
  box.append(sec);
}

function menuBlock(m) {
  const wrap = el('div', 'menu');
  const head = el('div', 'menu-head');
  head.append(el('h3', '', m.title));
  if (m.priceCents !== null) head.append(el('span', 'price', `${euro(m.priceCents)} a persona`));
  wrap.append(head);
  if (m.description) wrap.append(el('p', 'muted small', m.description));
  if (m.photos.length) {
    const g = el('div', 'gallery');
    g.append(...m.photos.map((p) => Object.assign(el('img'), { src: p.url, alt: m.title, loading: 'lazy' })));
    wrap.append(g);
  }
  let section;
  for (const it of m.items) {
    if (it.section && it.section !== section) wrap.append(el('h4', 'menu-section', it.section));
    section = it.section;
    const row = el('div', 'dish');
    const left = el('div');
    left.append(el('div', 'name', it.name));
    if (it.description) left.append(el('div', 'muted small', it.description));
    row.append(left);
    if (it.priceCents !== null) row.append(el('div', 'price', euro(it.priceCents)));
    wrap.append(row);
  }
  return wrap;
}

$('#prev').onclick = () => { day = addDays(day, -1); load(); };
$('#next').onclick = () => { day = addDays(day, 1); load(); };
$('#day-pick').addEventListener('change', (e) => { if (e.target.value) { day = e.target.value; load(); } });

load();
