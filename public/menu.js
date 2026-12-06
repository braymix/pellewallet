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
    const card = el('article', 'special-card');
    if (sd.photo) card.append(Object.assign(el('img'), { src: sd.photo, alt: '', loading: 'lazy' }));
    const body = el('div', 'body');
    body.append(el('div', 'when', `${cap(dayName(sd.date, { weekday: 'long', day: 'numeric', month: 'long' }))}${sd.service ? ' · ' + sd.service : ''}`));
    body.append(el('h3', '', sd.title));
    if (sd.description) body.append(el('p', 'small', sd.description));
    const acts = el('div', 'acts');
    acts.append(Object.assign(el('a', 'btn small', '📅 Prenota'), { href: bookUrl(sd.date, sd.serviceId) }));
    if (sd.menuId) {
      const b = el('button', 'btn ghost small', '🍽 Il menù');
      b.onclick = () => { day = sd.date; load().then(() => $('#services').scrollIntoView({ behavior: 'smooth' })); };
      acts.append(b);
    }
    body.append(acts);
    card.append(body);
    return card;
  }));
}

function renderDay(services) {
  const box = $('#services');
  box.replaceChildren();
  const withMenus = services.filter((s) => s.menus.length || s.special);
  if (!withMenus.length) {
    box.append(el('p', 'muted center', 'Il menù di questo giorno non è ancora pubblicato. Chiedi pure a noi!'));
    return;
  }
  for (const s of withMenus) {
    const sec = el('section', 'panel');
    sec.id = `s${s.service.id}`;
    sec.append(el('h2', '', s.service.name));
    if (s.special) {
      const sp = el('div', 'notice');
      sp.style.marginBottom = '12px';
      sp.append(el('strong', '', `⭐ ${s.special.title}`));
      if (s.special.description) sp.append(el('div', 'small', s.special.description));
      sec.append(sp);
    }
    for (const m of s.menus) sec.append(menuBlock(m));
    const book = Object.assign(el('a', 'btn secondary small', `📅 Prenota ${s.service.name.toLowerCase()}`), { href: bookUrl(day, s.service.id) });
    book.style.marginTop = '10px';
    sec.append(book);
    box.append(sec);
  }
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
