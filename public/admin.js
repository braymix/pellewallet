import { $, api, toast, fmtDate, loadConfig, t, tn, tm, locale } from '/common.js';
import { LANGS } from '/i18n.js';

const euro = (cents) => (cents / 100).toLocaleString(locale, { style: 'currency', currency: 'EUR' });
const num = (v) => Number(String(v).trim().replace(',', '.'));
const fmtNum = (n) => String(n).replace('.', (0.5).toLocaleString(locale).charAt(1));
const when = (d) => fmtDate(d, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

loadConfig();
let stats = null;

async function init() {
  const { role } = await api('/api/session');
  if (role !== 'admin') { $('#login').classList.remove('hidden'); return $('#pin').focus(); }
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  loadStats();
}

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/login', { method: 'POST', body: { pin: $('#pin').value } });
    init();
  } catch (err) { $('#login-err').textContent = err.message; }
});

$('#logout').addEventListener('click', async (e) => {
  e.preventDefault();
  await api('/api/logout', { method: 'POST' });
  location.reload();
});

document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
  document.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== b.dataset.tab));
  if (b.dataset.tab === 'announce') loadHistory();
  if (b.dataset.tab === 'customers') loadCustomers();
  if (b.dataset.tab === 'overview') loadStats();
  if (b.dataset.tab === 'loyalty') loadLoyalty();
  if (b.dataset.tab === 'ledger') loadLedger();
  if (b.dataset.tab === 'staff') loadStaff();
  if (b.dataset.tab === 'booking') loadBooking();
  if (b.dataset.tab === 'menus') loadMenus();
}));

// ---------------------------------------------------------------- panoramica

async function loadStats() {
  stats = await api('/api/admin/stats');
  const items = [
    [stats.customers, t('clienti iscritti')],
    [stats.withPush, t('con notifiche attive')],
    [stats.signups7d, t('nuovi negli ultimi 7 giorni')],
    [euro(stats.spent7dCents), t('spesa registrata in 7 giorni')],
    [stats.points30d, t('punti dati in 30 giorni')],
    [stats.redeemed30d, t('premi e omaggi usati in 30 giorni')],
    [stats.pendingRewards, t('omaggi ancora da usare')],
  ];
  $('#stats').innerHTML = '';
  for (const [v, l] of items) {
    const el = document.createElement('div');
    el.className = 'stat';
    el.innerHTML = '<b></b><span></span>';
    el.firstChild.textContent = v;
    el.lastChild.textContent = l;
    $('#stats').append(el);
  }
  $('#audience').textContent = tn(stats.newsAudience, 'La riceverà 1 persona.', 'La riceveranno {n} persone.') +
    (stats.lastAnnouncementAt ? ' ' + t('Ultima novità inviata il {date}.', { date: fmtDate(stats.lastAnnouncementAt) }) : '');
}

// ---------------------------------------------------------------- novità

const syncPreview = () => {
  $('#p-title').textContent = $('#a-title').value || t('Titolo');
  $('#p-body').textContent = $('#a-body').value || t('Messaggio');
  $('#a-title-n').textContent = `${$('#a-title').value.length}/60`;
  $('#a-body-n').textContent = `${$('#a-body').value.length}/180`;
};
$('#a-title').addEventListener('input', syncPreview);
$('#a-body').addEventListener('input', syncPreview);

async function sendAnnouncement(force = false) {
  const body = { title: $('#a-title').value, body: $('#a-body').value, force };
  try {
    const r = await api('/api/admin/announce', { method: 'POST', body });
    toast(tn(r.delivered, 'Inviata a 1 dispositivo 📣', 'Inviata a {n} dispositivi 📣'));
    $('#a-title').value = $('#a-body').value = '';
    syncPreview();
    loadHistory();
    loadStats();
  } catch (err) {
    if (err.data?.canForce && confirm(`${err.message}\n\n${t('Vuoi inviarla comunque?')}`)) return sendAnnouncement(true);
    $('#a-err').textContent = err.data?.canForce ? '' : err.message;
  }
}

$('#announce').addEventListener('submit', (e) => {
  e.preventDefault();
  $('#a-err').textContent = '';
  if (!stats) return;
  if (confirm(tn(stats.newsAudience, 'Inviare la novità a 1 persona?', 'Inviare la novità a {n} persone?'))) sendAnnouncement();
});

async function loadHistory() {
  if (!stats) await loadStats();
  const rows = await api('/api/admin/announcements');
  const box = $('#history');
  box.replaceChildren();
  if (!rows.length) box.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: t('Ancora nessuna.') }));
  for (const a of rows) {
    const el = document.createElement('div');
    el.className = 'list-item';
    el.innerHTML = '<strong></strong><div class="small"></div><div class="muted small"></div>';
    el.querySelector('strong').textContent = tm(a.title);
    el.children[1].textContent = tm(a.body);
    el.children[2].textContent = `${fmtDate(a.created_at, { day: 'numeric', month: 'short', year: 'numeric' })} · ${tn(a.recipients, '1 destinatario', '{n} destinatari')} · ${tn(a.delivered, '1 consegnata', '{n} consegnate')}`
      + (a.deleted_at ? ' · ' + t('eliminata il {date}', { date: fmtDate(a.deleted_at) }) : '');
    if (a.deleted_at) {
      el.style.opacity = '.5';
    } else {
      const del = document.createElement('button');
      del.className = 'btn danger small';
      del.style.marginTop = '6px';
      del.textContent = t('Elimina');
      del.onclick = async () => {
        if (!confirm(t('Eliminare "{title}"?', { title: tm(a.title) }) + '\n\n' + t("Sparisce dalle tessere di tutti. Chi l'ha già ricevuta sul telefono la vede sparire quando riapre la tessera."))) return;
        try {
          await api(`/api/admin/announcements/${a.id}`, { method: 'DELETE' });
          toast(t('Novità eliminata'));
          loadHistory();
        } catch (err) { toast(err.message); }
      };
      el.append(del);
    }
    box.append(el);
  }
}

// ---------------------------------------------------------------- clienti

let qTimer;
$('#q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(loadCustomers, 250); });

async function loadCustomers() {
  const rows = await api(`/api/admin/customers?q=${encodeURIComponent($('#q').value)}`);
  const box = $('#customers');
  box.replaceChildren();
  if (!rows.length) box.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: t('Nessun cliente trovato.') }));
  for (const c of rows) {
    const el = document.createElement('div');
    el.className = 'list-item';
    el.innerHTML = '<div style="display:flex;justify-content:space-between;gap:8px"><strong></strong><span class="badge"></span></div><div class="muted small"></div><button class="btn ghost small" style="margin-top:6px"></button>';
    el.querySelector('button').textContent = t('Copia link tessera');
    el.querySelector('strong').textContent = c.name;
    el.querySelector('.badge').textContent = tn(c.points, '1 punto', '{n} punti');
    const bday = c.birth_month ? ` · 🎂 ${c.birth_day}/${c.birth_month}` : '';
    el.querySelector('.muted').textContent = `${c.code}${c.email ? ' · ' + c.email : ''}${bday} · ${c.has_push ? '🔔' : '🔕'}${c.news_opt_in ? '' : ' · ' + t('no novità')} · ${t('dal {date}', { date: fmtDate(c.created_at, { day: 'numeric', month: 'short', year: 'numeric' }) })}`;
    const adj = document.createElement('button');
    adj.className = 'btn ghost small';
    adj.style.margin = '6px 0 0 6px';
    adj.textContent = t('Correggi punti');
    adj.onclick = async () => {
      const pts = Number(prompt(t('Quanti punti aggiungere a {name}? (negativo per toglierli)', { name: c.name }), ''));
      if (!Number.isInteger(pts) || !pts) return;
      // Il motivo proposto si salva in italiano, così ogni cliente lo legge nella sua lingua.
      const def = pts > 0 ? 'Regalo dei proprietari' : 'Correzione';
      let note = prompt(t('Motivo (lo vede anche il cliente):'), t(def));
      if (note === null) return;
      if (note === t(def)) note = def;
      try {
        await api(`/api/admin/customers/${c.id}/adjust`, { method: 'POST', body: { points: pts, note } });
        toast(t('Punti aggiornati'));
        loadCustomers();
      } catch (err) { toast(err.message); }
    };
    el.append(adj);
    el.querySelector('button').onclick = async () => {
      // Per chi ha cambiato telefono: mandategli questo link (WhatsApp, email...).
      try { await navigator.clipboard.writeText(c.cardLink); toast(t('Link copiato: mandalo al cliente')); }
      catch { prompt(t('Link della tessera:'), c.cardLink); }
    };
    box.append(el);
  }
}

// ---------------------------------------------------------------- punti e premi

async function loadLoyalty() {
  const { rules, catalog } = await api('/api/admin/loyalty');
  $('#r-ppe').value = fmtNum(rules.pointsPerEuro);
  $('#r-confirm').value = fmtNum(rules.confirmAboveEur);
  $('#r-max').value = fmtNum(rules.maxPurchaseEur);
  $('#r-expiry').value = rules.pointsExpiryMonths;
  const coffee = catalog.find((i) => i.active);
  $('#r-hint').textContent = coffee
    ? t('Con queste regole, per {prize} servono {amount} di spesa.', { prize: `${coffee.emoji} ${t(coffee.title)}`, amount: euro(Math.ceil((coffee.points / rules.pointsPerEuro) * 100)) })
    : '';

  const box = $('#catalog');
  box.replaceChildren();
  for (const item of catalog) {
    const el = document.createElement('form');
    el.className = 'inline-form list-item';
    if (!item.active) el.style.opacity = '.5';
    el.innerHTML = `<input type="text" name="emoji" aria-label="Emoji"><input type="text" name="title" aria-label="${t('Nome')}"><input type="text" name="points" inputmode="numeric" aria-label="${t('Punti')}">`
      + `<div style="grid-column:1/-1;display:flex;gap:8px"><button class="btn small">${t('Salva')}</button><button type="button" class="btn ghost small"></button></div>`;
    const f = el.elements;
    f.emoji.value = item.emoji;
    f.title.value = item.title;
    f.points.value = item.points;
    const toggle = el.querySelector('button[type=button]');
    toggle.textContent = item.active ? t('Disattiva') : t('Riattiva');
    const save = async (active) => {
      try {
        await api(`/api/admin/catalog/${item.id}`, { method: 'PUT', body: { emoji: f.emoji.value, title: f.title.value, points: Number(f.points.value), active } });
        toast(t('Premio salvato'));
        loadLoyalty();
      } catch (err) { toast(err.message); }
    };
    el.addEventListener('submit', (e) => { e.preventDefault(); save(!!item.active); });
    toggle.onclick = () => save(!item.active);
    box.append(el);
  }
}

$('#rules-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/loyalty/rules', { method: 'PUT', body: {
      pointsPerEuro: num($('#r-ppe').value), confirmAboveEur: num($('#r-confirm').value),
      maxPurchaseEur: num($('#r-max').value), pointsExpiryMonths: num($('#r-expiry').value),
    }});
    toast(t('Regole salvate'));
    loadLoyalty();
  } catch (err) { toast(err.message); }
});

$('#new-prize').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/catalog', { method: 'POST', body: { emoji: $('#np-emoji').value, title: $('#np-title').value, points: Number($('#np-points').value) } });
    $('#np-title').value = $('#np-points').value = '';
    toast(t('Premio aggiunto'));
    loadLoyalty();
  } catch (err) { toast(err.message); }
});

// ---------------------------------------------------------------- movimenti

async function loadLedger() {
  const rows = await api('/api/admin/ledger');
  const box = $('#ledger');
  box.replaceChildren();
  if (!rows.length) box.append(Object.assign(document.createElement('p'), { className: 'muted', textContent: t('Ancora nessuna operazione.') }));
  for (const l of rows) {
    const el = document.createElement('div');
    el.className = 'op' + (l.voided ? ' voided' : '');
    el.innerHTML = '<div><div><strong></strong> · <span class="what"></span></div><div class="muted small"></div></div><div style="display:flex;gap:8px;align-items:center"><span class="pts"></span></div>';
    el.querySelector('strong').textContent = l.customerName;
    el.querySelector('.what').textContent = l.kind === 'purchase' ? t('spesa {amount}', { amount: euro(l.amountCents) }) : tm(l.label || l.kind);
    el.querySelector('.muted').textContent = `${when(l.createdAt)} · ${l.staffName ? t(l.staffName) : '—'}${l.voided ? ' · ' + t('annullata da {name}', { name: t(l.voidedBy ?? '') }) : ''}`;
    const pts = el.querySelector('.pts');
    pts.textContent = `${l.points > 0 ? '+' : ''}${l.points}`;
    if (l.points > 0) pts.classList.add('plus');
    if (!l.voided) {
      const b = document.createElement('button');
      b.className = 'btn ghost small';
      b.textContent = t('Annulla');
      b.onclick = async () => {
        if (!confirm(t('Annullare questa operazione di {name}?', { name: l.customerName }))) return;
        try { await api(`/api/admin/ledger/${l.id}/undo`, { method: 'POST' }); toast(t('Annullata')); loadLedger(); }
        catch (err) { toast(err.message); }
      };
      el.lastChild.append(b);
    }
    box.append(el);
  }
}

// ---------------------------------------------------------------- staff

async function loadStaff() {
  const { sharedPinActive, staff } = await api('/api/admin/staff');
  $('#shared-pin').textContent = sharedPinActive
    ? t('⚠️ Ora al bancone si entra con il PIN condiviso. Aggiungete un PIN per ogni persona: ogni operazione resterà firmata e il PIN condiviso smetterà di funzionare.')
    : t('Ogni persona entra al bancone con il suo PIN e firma le operazioni. Il PIN condiviso è disattivato.');
  const box = $('#staff-list');
  box.replaceChildren();
  for (const p of staff) {
    const el = document.createElement('div');
    el.className = 'op';
    if (!p.active) el.style.opacity = '.5';
    el.innerHTML = '<div><strong></strong><div class="muted small"></div></div><div style="display:flex;gap:6px"></div>';
    el.querySelector('strong').textContent = p.name;
    el.querySelector('.muted').textContent = p.active ? tn(p.ops30d, '1 operazione in 30 giorni', '{n} operazioni in 30 giorni') : t('disattivato');
    const actions = el.lastChild;
    const mk = (label, fn) => { const b = document.createElement('button'); b.className = 'btn ghost small'; b.textContent = label; b.onclick = fn; actions.append(b); };
    const update = async (body, msg) => {
      try { await api(`/api/admin/staff/${p.id}`, { method: 'PUT', body }); toast(msg); loadStaff(); }
      catch (err) { toast(err.message); }
    };
    if (p.active) {
      mk(t('Cambia PIN'), () => { const pin = prompt(t('Nuovo PIN per {name} (4-8 cifre):', { name: p.name })); if (pin) update({ pin }, t('PIN cambiato')); });
      mk(t('Disattiva'), () => confirm(t('Disattivare {name}? Verrà disconnesso subito.', { name: p.name })) && update({ active: false }, t('Disattivato')));
    } else {
      mk(t('Riattiva'), () => { const pin = prompt(t('Nuovo PIN per {name} (4-8 cifre):', { name: p.name })); if (pin) update({ active: true, pin }, t('Riattivato')); });
    }
    box.append(el);
  }
}

$('#new-staff').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/staff', { method: 'POST', body: { name: $('#ns-name').value, pin: $('#ns-pin').value } });
    $('#ns-name').value = $('#ns-pin').value = '';
    toast(t('Aggiunto'));
    loadStaff();
  } catch (err) { toast(err.message); }
});

// ---------------------------------------------------------------- prenotazioni

// Iniziali dei giorni da lunedì (il 1° gennaio 2024 era lunedì) nella lingua della pagina; i valori sono quelli di getUTCDay.
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => [String((i + 1) % 7),
  new Date(Date.UTC(2024, 0, 1 + i)).toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' })]);
const dayName = (date) => new Date(date + 'T12:00:00Z').toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
let booking = null;

async function loadBooking() {
  booking = await api('/api/admin/booking');
  const r = booking.rules;
  $('#br-enabled').checked = r.enabled;
  $('#br-phone').value = r.phone;
  $('#br-max').value = r.maxPartyOnline;
  $('#br-days').value = r.daysAhead;
  $('#br-notice').value = fmtNum(r.noticeMinutes / 60);
  $('#br-call').value = r.callDaysBefore;
  $('#br-reminder').value = r.reminderHour;

  $('#services-list').replaceChildren(...booking.services.map(serviceForm));
  $('#new-service').replaceChildren(serviceForm(null));

  const names = Object.fromEntries(booking.services.map((s) => [s.id, s.name]));
  const sel = $('#nc-service');
  sel.replaceChildren(new Option(t('Tutto il giorno'), ''), ...booking.services.filter((s) => s.active).map((s) => new Option(t(s.name), s.id)));
  $('#nc-date').min = booking.today;

  const cl = $('#closures');
  cl.replaceChildren();
  if (!booking.closures.length) cl.append(Object.assign(document.createElement('p'), { className: 'muted small', textContent: t('Nessuna in programma.') }));
  for (const c of booking.closures) {
    const el = document.createElement('div');
    el.className = 'op';
    el.innerHTML = '<div><strong></strong><div class="muted small"></div></div><button class="btn ghost small"></button>';
    el.querySelector('button').textContent = t('Togli');
    el.querySelector('strong').textContent = `${dayName(c.date)} · ${c.serviceId ? t(names[c.serviceId]) : t('tutto il giorno')}`;
    el.querySelector('.muted').textContent = (c.capacity === null ? t('Chiuso') : tn(c.capacity, '1 coperto', '{n} coperti')) + (c.note ? ` · ${c.note}` : '');
    el.querySelector('button').onclick = async () => {
      try { await api(`/api/admin/booking/closures/${c.id}`, { method: 'DELETE' }); toast(t('Tolto')); loadBooking(); }
      catch (err) { toast(err.message); }
    };
    cl.append(el);
  }

  const tb = $('#tables');
  tb.replaceChildren();
  for (const tb of booking.tables) {
    const el = document.createElement('form');
    el.className = 'inline-form list-item';
    el.style.gridTemplateColumns = '1fr 5.5rem';
    if (!tb.active) el.style.opacity = '.5';
    el.innerHTML = `<input type="text" name="name" aria-label="${t('Nome')}"><input type="text" name="seats" inputmode="numeric" aria-label="${t('Posti')}">`
      + `<div style="grid-column:1/-1;display:flex;gap:8px"><button class="btn small">${t('Salva')}</button><button type="button" class="btn ghost small"></button></div>`;
    el.elements.name.value = tb.name;
    el.elements.seats.value = tb.seats;
    const toggle = el.querySelector('button[type=button]');
    toggle.textContent = tb.active ? t('Togli') : t('Rimetti');
    const save = async (active) => {
      try {
        await api(`/api/admin/booking/tables/${tb.id}`, { method: 'PUT', body: { name: el.elements.name.value, seats: Number(el.elements.seats.value), active } });
        toast(t('Tavolo salvato'));
        loadBooking();
      } catch (err) { toast(err.message); }
    };
    el.addEventListener('submit', (e) => { e.preventDefault(); save(!!tb.active); });
    toggle.onclick = () => save(!tb.active);
    tb.append(el);
  }
}

/** Modulo di un servizio (s = null per crearne uno nuovo). */
function serviceForm(s) {
  const el = document.createElement('form');
  el.className = 'list-item';
  if (s && !s.active) el.style.opacity = '.5';
  el.innerHTML = `
    <input type="text" name="name" maxlength="30" placeholder="${t('Es. Pranzo')}" aria-label="${t('Nome del servizio')}">
    <div class="slots" style="margin:8px 0 0"></div>
    <div class="row" style="margin-top:8px">
      <label style="margin:0">${t('Primo arrivo')}<input type="time" name="firstTime"></label>
      <label style="margin:0">${t('Ultimo arrivo')}<input type="time" name="lastTime"></label>
    </div>
    <div class="row" style="margin-top:8px">
      <label style="margin:0">${t('Ogni')}<select name="stepMinutes">${[15, 20, 30, 45, 60].map((m) => `<option value="${m}">${t('{n} min', { n: m })}</option>`).join('')}</select></label>
      <label style="margin:0">${t('Coperti')}<input type="text" name="capacity" inputmode="numeric"></label>
      <label style="margin:0">${t('Per orario')}<input type="text" name="slotCapacity" inputmode="numeric"></label>
    </div>
    <div style="display:flex;gap:8px;margin-top:10px"><button class="btn small"></button></div>`;
  const f = el.elements;
  f.name.value = s?.name ?? '';
  f.firstTime.value = s?.firstTime ?? '19:30';
  f.lastTime.value = s?.lastTime ?? '21:30';
  f.stepMinutes.value = String(s?.stepMinutes ?? 30);
  if (![...f.stepMinutes.options].some((o) => o.value === f.stepMinutes.value)) f.stepMinutes.add(new Option(t('{n} min', { n: s.stepMinutes }), s.stepMinutes, true, true));
  f.capacity.value = s?.capacity ?? 40;
  f.slotCapacity.value = s?.slotCapacity ?? 0;

  let days = s?.weekdays ?? '0123456';
  const wd = el.querySelector('.slots');
  for (const [d, label] of WEEKDAYS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.classList.toggle('on', days.includes(d));
    b.onclick = () => { days = days.includes(d) ? days.replace(d, '') : days + d; b.classList.toggle('on', days.includes(d)); };
    wd.append(b);
  }

  const save = async (active) => {
    const body = {
      name: f.name.value, weekdays: days, firstTime: f.firstTime.value, lastTime: f.lastTime.value,
      stepMinutes: Number(f.stepMinutes.value), capacity: Number(f.capacity.value), slotCapacity: Number(f.slotCapacity.value || 0), active,
    };
    try {
      await api(s ? `/api/admin/booking/services/${s.id}` : '/api/admin/booking/services', { method: s ? 'PUT' : 'POST', body });
      toast(s ? t('Servizio salvato') : t('Servizio aggiunto'));
      loadBooking();
    } catch (err) { toast(err.message); }
  };
  const btns = el.lastElementChild;
  btns.firstChild.textContent = s ? t('Salva') : t('Aggiungi servizio');
  el.addEventListener('submit', (e) => { e.preventDefault(); save(s ? s.active : true); });
  if (s) {
    const tg = document.createElement('button');
    tg.type = 'button';
    tg.className = 'btn ghost small';
    tg.textContent = s.active ? t('Disattiva') : t('Riattiva');
    tg.onclick = () => save(!s.active);
    btns.append(tg);
  }
  return el;
}

$('#br-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/booking/rules', { method: 'PUT', body: {
      enabled: $('#br-enabled').checked ? 1 : 0, phone: $('#br-phone').value,
      maxPartyOnline: num($('#br-max').value), daysAhead: num($('#br-days').value),
      noticeMinutes: Math.round(num($('#br-notice').value) * 60), callDaysBefore: num($('#br-call').value),
      reminderHour: num($('#br-reminder').value),
    }});
    toast(t('Salvato'));
    loadBooking();
  } catch (err) { toast(err.message); }
});

$('#nc-kind').addEventListener('change', () => $('#nc-cap').classList.toggle('hidden', $('#nc-kind').value !== 'cap'));

$('#new-closure').addEventListener('submit', async (e) => {
  e.preventDefault();
  const closed = $('#nc-kind').value === 'closed';
  try {
    const r = await api('/api/admin/booking/closures', { method: 'POST', body: {
      date: $('#nc-date').value, serviceId: $('#nc-service').value || null, closed,
      capacity: closed ? null : num($('#nc-cap').value), note: $('#nc-note').value,
    }});
    $('#nc-note').value = $('#nc-cap').value = '';
    if (r.existing) alert(tn(r.existing, 'Attenzione: quel giorno c\'è già 1 prenotazione. Resta nel libro: avvisate il cliente e disdite dal libro.', 'Attenzione: quel giorno ci sono già {n} prenotazioni. Restano nel libro: avvisate i clienti e disdite dal libro.'));
    else toast(t('Aggiunto'));
    loadBooking();
  } catch (err) { toast(err.message); }
});

$('#new-table').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/booking/tables', { method: 'POST', body: { name: $('#nt-name').value, seats: Number($('#nt-seats').value) } });
    $('#nt-name').value = $('#nt-seats').value = '';
    toast(t('Tavolo aggiunto'));
    loadBooking();
  } catch (err) { toast(err.message); }
});

// ---------------------------------------------------------------- menù e giornate speciali

let menusData = null;
let editingSpecial = null;
let specialMediaId = null;

/** "12,50" -> 1250; vuoto -> null. */
const toCents = (v) => (String(v).trim() === '' ? null : Math.round(num(v) * 100));
const fromCents = (c) => (c === null || c === undefined ? '' : fmtNum(c / 100));

/** Rimpicciolisce la foto nel browser (lato lungo 1600 px, JPEG) e la carica. */
async function uploadPhoto(file) {
  let blob = file;
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (bmp) {
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
  }
  const res = await fetch('/api/admin/media', { method: 'POST', headers: { 'content-type': blob.type || 'image/jpeg' }, body: blob });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || t('Errore {n}', { n: res.status }));
  return data;
}

/**
 * Testi in più lingue: in alto le bandierine scelgono in che lingua si scrive; i campi legati con bind()
 * mostrano e salvano il testo di quella lingua. L'italiano è la base: se una traduzione manca,
 * i clienti vedono il testo italiano (che compare in grigio nel campo vuoto).
 * store = { it: { campo: testo }, en: { ... }, ... }
 */
function textLangs() {
  let cur = 'it';
  const bound = [];
  const bar = document.createElement('div');
  bar.className = 'lang-tabs';
  const hint = Object.assign(document.createElement('p'), { className: 'muted small hidden lang-hint' });
  const show = (b) => {
    for (const [f, el] of Object.entries(b.inputs)) {
      el.value = b.store[cur]?.[f] ?? '';
      el.placeholder = cur === 'it' ? b.ph[f] : (b.store.it?.[f] || b.ph[f]);
    }
  };
  const filled = (code) => bound.some((b) => b.inputs[Object.keys(b.inputs)[0]].isConnected
    && Object.values(b.store[code] ?? {}).some((v) => v && v.trim()));
  const paint = () => {
    for (const btn of bar.querySelectorAll('button')) {
      btn.classList.toggle('on', btn.dataset.lang === cur);
      btn.classList.toggle('done', btn.dataset.lang !== 'it' && filled(btn.dataset.lang));
    }
    const l = LANGS.find((x) => x.code === cur);
    hint.textContent = t('Stai scrivendo in {lang}: dove lasci vuoto, i clienti leggono l\'italiano.', { lang: `${l.flag} ${l.name}` });
    hint.classList.toggle('hidden', cur === 'it');
  };
  const label = Object.assign(document.createElement('span'), { className: 'muted small', textContent: t('Testi in') });
  bar.append(label);
  for (const l of LANGS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.lang = l.code;
    btn.title = l.name;
    btn.textContent = `${l.flag} ${l.code.toUpperCase()}`;
    btn.onclick = () => { cur = l.code; bound.forEach(show); paint(); };
    bar.append(btn);
  }
  paint();
  return {
    bar, hint,
    get lang() { return cur; },
    /** Lega dei campi (nome → input) ai testi di store. */
    bind(store, inputs) {
      const b = { store, inputs, ph: {} };
      for (const [f, el] of Object.entries(inputs)) {
        b.ph[f] = el.placeholder;
        el.addEventListener('input', () => { (store[cur] ??= {})[f] = el.value; if (cur !== 'it') paint(); });
      }
      bound.push(b);
      show(b);
      return b;
    },
    /** Torna all'italiano e dimentica i campi legati (per un modulo che si riempie di nuovo). */
    reset() { cur = 'it'; bound.length = 0; paint(); },
    refresh() { bound.forEach(show); paint(); },
  };
}

/** Le traduzioni da mandare al server: tutte le lingue tranne l'italiano. */
const translationsOf = (store) => Object.fromEntries(Object.entries(store).filter(([code]) => code !== 'it'));
/** Il testo italiano, o se manca il primo tradotto (un campo obbligatorio scritto solo in un'altra lingua). */
const baseText = (store, f) => (store.it?.[f] ?? '').trim()
  || Object.entries(store).find(([code, v]) => code !== 'it' && v?.[f]?.trim())?.[1][f] || '';

async function loadMenus(openId = null) {
  const open = openId ?? [...document.querySelectorAll('#menus-list details[open]')].map((d) => Number(d.dataset.id));
  menusData = await api('/api/admin/menus');
  $('#menus-list').replaceChildren(...menusData.menus.map((m) => menuEditor(m, [].concat(open).includes(m.id))));
  if (!menusData.menus.length) $('#menus-list').append(Object.assign(document.createElement('p'), { className: 'muted small', textContent: t('Ancora nessun menù.') }));
  renderSpecials();
}

function menuEditor(m, open) {
  const det = document.createElement('details');
  det.className = 'list-item';
  det.dataset.id = m.id;
  det.open = open;
  if (!m.active) det.style.opacity = '.55';
  const svcName = menusData.services.find((s) => s.id === m.serviceId)?.name;
  const svc = svcName ? t(svcName) : t('tutti i servizi');
  const days = m.weekdays ? WEEKDAYS.filter(([d]) => m.weekdays.includes(d)).map(([, l]) => l).join(' ') : t('solo giornate speciali');
  det.innerHTML = `<summary style="cursor:pointer"><strong></strong> <span class="muted small"></span></summary>
    <form style="margin-top:10px">
      <input type="text" name="title" maxlength="60" placeholder="${t('Es. Menù del pranzo')}" aria-label="${t('Nome del menù')}">
      <textarea name="description" maxlength="300" placeholder="${t('Descrizione (facoltativa)')}" style="margin-top:8px;min-height:56px" aria-label="${t('Descrizione')}"></textarea>
      <div class="row" style="margin-top:8px">
        <label style="margin:0">${t('Prezzo fisso €')} <span class="muted small">${t('(facoltativo)')}</span><input type="text" name="price" inputmode="decimal"></label>
        <label style="margin:0">${t('Servizio')}<select name="service"></select></label>
      </div>
      <label>${t('Giorni')}</label>
      <div class="slots days"></div>
      <label>${t('Piatti')}</label>
      <div class="dishes"></div>
      <button type="button" class="btn ghost small add-dish">${t('＋ Aggiungi piatto')}</button>
      <label>${t('Foto')}</label>
      <div class="thumbs"></div>
      <input type="file" accept="image/*" multiple class="hidden">
      <button type="button" class="btn ghost small add-photo">${t('📷 Aggiungi foto')}</button>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:14px">
        <button class="btn small">${t('Salva il menù')}</button>
        <button type="button" class="btn ghost small toggle"></button>
        <button type="button" class="btn danger small delete">${t('Elimina')}</button>
      </div>
    </form>`;
  det.querySelector('strong').textContent = m.title;
  det.querySelector('summary .muted').textContent = `${days} · ${svc}${m.priceCents !== null ? ` · ${euro(m.priceCents)}` : ''}${m.active ? '' : ' · ' + t('disattivato')}`;
  const form = det.querySelector('form');
  const f = form.elements;
  const langs = textLangs();
  form.prepend(langs.bar, langs.hint);
  const texts = { ...structuredClone(m.translations ?? {}), it: { title: m.title, description: m.description ?? '' } };
  langs.bind(texts, { title: f.title, description: f.description });
  f.price.value = fromCents(m.priceCents);
  f.service.replaceChildren(new Option(t('Tutti i servizi'), ''), ...menusData.services.map((s) => new Option(t(s.name), s.id)));
  f.service.value = m.serviceId ?? '';

  let days_ = m.weekdays;
  for (const [d, label] of WEEKDAYS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.classList.toggle('on', days_.includes(d));
    b.onclick = () => { days_ = days_.includes(d) ? days_.replace(d, '') : days_ + d; b.classList.toggle('on', days_.includes(d)); };
    det.querySelector('.days').append(b);
  }

  // Piatti: sezione, nome, prezzo e descrizione; si spostano con le frecce.
  const dishes = det.querySelector('.dishes');
  const sections = [...new Set(m.items.map((i) => i.section).filter(Boolean))];
  const listId = `sections-${m.id}`;
  const dl = document.createElement('datalist');
  dl.id = listId;
  dl.append(...['Antipasti', 'Primi', 'Secondi', 'Contorni', 'Dolci', 'Bevande', ...sections].filter((x, i, a) => a.indexOf(x) === i).map((x) => new Option(x)));
  det.append(dl);
  const dishRow = (it = {}) => {
    const row = document.createElement('div');
    row.className = 'dish-edit';
    row.innerHTML = `<div class="dish-grid">
        <input type="text" name="section" placeholder="${t('Sezione')}" list="${listId}" maxlength="40" aria-label="${t('Sezione')}">
        <input type="text" name="name" placeholder="${t('Piatto')}" maxlength="80" aria-label="${t('Piatto')}">
        <input type="text" name="price" placeholder="€" inputmode="decimal" aria-label="${t('Prezzo')}">
      </div>
      <div class="dish-grid2">
        <input type="text" name="desc" placeholder="${t('Descrizione, allergeni… (facoltativa)')}" maxlength="200" aria-label="${t('Descrizione')}">
        <button type="button" class="iconbtn up" aria-label="${t('Su')}">↑</button><button type="button" class="iconbtn down" aria-label="${t('Giù')}">↓</button><button type="button" class="iconbtn del" aria-label="${t('Togli')}">✕</button>
      </div>`;
    row.texts = { ...structuredClone(it.translations ?? {}), it: { section: it.section ?? '', name: it.name ?? '', description: it.description ?? '' } };
    langs.bind(row.texts, { section: row.querySelector('[name=section]'), name: row.querySelector('[name=name]'), description: row.querySelector('[name=desc]') });
    row.querySelector('[name=price]').value = fromCents(it.priceCents);
    row.querySelector('.up').onclick = () => row.previousElementSibling?.before(row);
    row.querySelector('.down').onclick = () => row.nextElementSibling?.after(row);
    row.querySelector('.del').onclick = () => row.remove();
    return row;
  };
  dishes.append(...m.items.map((it) => dishRow({ ...it, section: it.sectionKey ?? it.section })));
  det.querySelector('.add-dish').onclick = () => {
    const last = dishes.lastElementChild?.texts;
    const row = dishRow({ section: last?.it.section, translations: last && Object.fromEntries(Object.entries(last).filter(([c, v]) => c !== 'it' && v.section).map(([c, v]) => [c, { section: v.section }])) });
    dishes.append(row);
    row.querySelector('[name=name]').focus();
  };

  const thumbs = det.querySelector('.thumbs');
  for (const p of m.photos) {
    const th = document.createElement('div');
    th.className = 'thumb';
    th.innerHTML = `<img alt=""><button type="button" aria-label="${t('Togli la foto')}">✕</button>`;
    th.querySelector('img').src = p.url;
    th.querySelector('button').onclick = async () => {
      if (!confirm(t('Togliere questa foto dal menù?'))) return;
      try { await api(`/api/admin/menus/${m.id}/photos/${p.id}`, { method: 'DELETE' }); loadMenus(); }
      catch (err) { toast(err.message); }
    };
    thumbs.append(th);
  }
  const file = det.querySelector('input[type=file]');
  det.querySelector('.add-photo').onclick = () => file.click();
  file.onchange = async () => {
    const btn = det.querySelector('.add-photo');
    btn.disabled = true;
    try {
      for (const fl of file.files) {
        btn.textContent = t('Carico {name}…', { name: fl.name });
        const { id } = await uploadPhoto(fl);
        await api(`/api/admin/menus/${m.id}/photos`, { method: 'POST', body: { mediaId: id } });
      }
      toast(t('Foto aggiunte'));
      loadMenus();
    } catch (err) {
      toast(err.message);
      btn.disabled = false;
      btn.textContent = t('📷 Aggiungi foto');
    }
  };

  const collect = (active) => {
    const rows = [...dishes.children];
    // Una sezione tradotta su un piatto vale per tutti i piatti con la stessa sezione italiana.
    const secTr = {};
    for (const r of rows) for (const [code, v] of Object.entries(r.texts)) {
      if (code !== 'it' && v.section?.trim() && r.texts.it.section) ((secTr[r.texts.it.section] ??= {})[code] ??= v.section);
    }
    return {
      title: baseText(texts, 'title'), description: texts.it.description, translations: translationsOf(texts),
      priceCents: toCents(f.price.value), serviceId: f.service.value || null, weekdays: days_, active,
      items: rows.map((r) => {
        const tr = translationsOf(r.texts);
        for (const [code, sec] of Object.entries(secTr[r.texts.it.section] ?? {})) if (!tr[code]?.section) (tr[code] ??= {}).section = sec;
        return {
          section: r.texts.it.section, name: baseText(r.texts, 'name'), description: r.texts.it.description,
          priceCents: toCents(r.querySelector('[name=price]').value), translations: tr,
        };
      }),
    };
  };
  const save = async (active) => {
    try {
      await api(`/api/admin/menus/${m.id}`, { method: 'PUT', body: collect(active) });
      toast(t('Menù salvato'));
      loadMenus();
    } catch (err) { toast(err.message); }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); save(m.active); });
  const toggle = det.querySelector('.toggle');
  toggle.textContent = m.active ? t('Disattiva') : t('Riattiva');
  toggle.onclick = () => save(!m.active);
  det.querySelector('.delete').onclick = async () => {
    if (!confirm(t('Eliminare "{title}" con piatti e foto? Non si può annullare.', { title: m.title }))) return;
    try { await api(`/api/admin/menus/${m.id}`, { method: 'DELETE' }); toast(t('Menù eliminato')); loadMenus(); }
    catch (err) { toast(err.message); }
  };
  return det;
}

$('#new-menu').onclick = async () => {
  try {
    const m = await api('/api/admin/menus', { method: 'POST', body: { title: t('Nuovo menù'), weekdays: '', items: [] } });
    await loadMenus([m.id]);
    document.querySelector(`#menus-list details[data-id="${m.id}"] input[name=title]`)?.select();
  } catch (err) { toast(err.message); }
};

// ---------------------------------------------------------------- giornate speciali

function renderSpecials() {
  const services = Object.fromEntries(menusData.services.map((s) => [s.id, s.name]));
  const menus = Object.fromEntries(menusData.menus.map((m) => [m.id, m.title]));
  const box = $('#specials-list');
  box.replaceChildren();
  if (!menusData.specials.length) box.append(Object.assign(document.createElement('p'), { className: 'muted small', textContent: t('Nessuna in programma.') }));
  for (const sd of menusData.specials) {
    const el = document.createElement('div');
    el.className = 'list-item special-row';
    el.innerHTML = '<img alt="" class="hidden"><div style="flex:1;min-width:0"><strong></strong><div class="muted small"></div><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"></div></div>';
    if (sd.photo) { el.querySelector('img').src = sd.photo; el.querySelector('img').classList.remove('hidden'); }
    el.querySelector('strong').textContent = sd.title;
    el.querySelector('.muted').textContent = [
      `${dayName(sd.date)} · ${sd.serviceId ? t(services[sd.serviceId] ?? '') : t('tutto il giorno')}`,
      sd.menuId ? t('menù: {title}', { title: menus[sd.menuId] ?? '—' }) : t('menù di tutti i giorni'),
      sd.capacity ? tn(sd.capacity, '1 coperto', '{n} coperti') : null,
      sd.announcedAt ? t('annunciata il {date}', { date: fmtDate(sd.announcedAt) }) : t('non ancora annunciata'),
    ].filter(Boolean).join(' · ');
    const acts = el.querySelector('div[style*="flex-wrap"]');
    const mk = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = label; b.onclick = fn; acts.append(b); };
    mk(t('📣 Annuncia'), 'btn small', () => announceSpecial(sd));
    mk(t('Modifica'), 'btn ghost small', () => editSpecial(sd));
    mk(t('Elimina'), 'btn danger small', async () => {
      if (!confirm(t('Eliminare "{title}"? Le prenotazioni di quel giorno restano.', { title: sd.title }))) return;
      try { await api(`/api/admin/specials/${sd.id}`, { method: 'DELETE' }); toast(t('Eliminata')); resetSpecialForm(); loadMenus(); }
      catch (err) { toast(err.message); }
    });
    box.append(el);
  }

  $('#sp-service').replaceChildren(new Option(t('Tutto il giorno'), ''), ...menusData.services.map((s) => new Option(t(s.name), s.id)));
  $('#sp-menu').replaceChildren(new Option(t('Quelli di tutti i giorni'), ''), ...menusData.menus.filter((m) => m.active).map((m) => new Option(m.title, m.id)));
  $('#sp-date').min = menusData.today;
  if (editingSpecial) fillSpecialForm(editingSpecial);
}

function setSpecialPhoto(mediaId, url) {
  specialMediaId = mediaId;
  const box = $('#sp-photo');
  box.replaceChildren();
  if (!mediaId) return;
  const th = document.createElement('div');
  th.className = 'thumb';
  th.innerHTML = `<img alt=""><button type="button" aria-label="${t('Togli la foto')}">✕</button>`;
  th.querySelector('img').src = url;
  th.querySelector('button').onclick = () => setSpecialPhoto(null);
  box.append(th);
}

// Titolo e descrizione della giornata in più lingue, come nei menù.
const spLangs = textLangs();
$('#sp-title').before(spLangs.bar, spLangs.hint);
let spTexts = { it: {} };
function bindSpecialTexts(sd) {
  spTexts = { ...structuredClone(sd?.translations ?? {}), it: { title: sd?.title ?? '', description: sd?.description ?? '' } };
  spLangs.reset();
  spLangs.bind(spTexts, { title: $('#sp-title'), description: $('#sp-desc') });
}
bindSpecialTexts(null);

function fillSpecialForm(sd) {
  $('#sp-heading').textContent = t('Modifica: {title}', { title: sd.title });
  $('#sp-date').value = sd.date;
  $('#sp-service').value = sd.serviceId ?? '';
  bindSpecialTexts(sd);
  $('#sp-menu').value = sd.menuId ?? '';
  $('#sp-cap').value = sd.capacity ?? '';
  setSpecialPhoto(sd.mediaId, sd.photo);
  $('#sp-save').textContent = t('Salva la giornata');
  $('#sp-cancel').classList.remove('hidden');
}

function editSpecial(sd) {
  editingSpecial = sd;
  fillSpecialForm(sd);
  $('#special-form').scrollIntoView({ behavior: 'smooth' });
}

function resetSpecialForm() {
  editingSpecial = null;
  $('#special-form').reset();
  bindSpecialTexts(null);
  setSpecialPhoto(null);
  $('#sp-heading').textContent = t('Nuova giornata speciale');
  $('#sp-save').textContent = t('Aggiungi giornata');
  $('#sp-cancel').classList.add('hidden');
}
$('#sp-cancel').onclick = resetSpecialForm;

$('#sp-pick').onclick = () => $('#sp-file').click();
$('#sp-file').onchange = async () => {
  const fl = $('#sp-file').files[0];
  if (!fl) return;
  $('#sp-pick').disabled = true;
  try {
    const { id, url } = await uploadPhoto(fl);
    setSpecialPhoto(id, url);
  } catch (err) { toast(err.message); }
  $('#sp-pick').disabled = false;
  $('#sp-file').value = '';
};

$('#special-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    date: $('#sp-date').value, serviceId: $('#sp-service').value || null, title: baseText(spTexts, 'title'),
    description: spTexts.it.description ?? '', translations: translationsOf(spTexts), menuId: $('#sp-menu').value || null, mediaId: specialMediaId,
    capacity: $('#sp-cap').value.trim() === '' ? null : num($('#sp-cap').value),
  };
  try {
    if (editingSpecial) await api(`/api/admin/specials/${editingSpecial.id}`, { method: 'PUT', body });
    else await api('/api/admin/specials', { method: 'POST', body });
    toast(editingSpecial ? t('Giornata salvata') : t('Giornata aggiunta: ora puoi annunciarla 📣'));
    resetSpecialForm();
    loadMenus();
  } catch (err) { toast(err.message); }
});

async function announceSpecial(sd, force = false) {
  if (!force) {
    if (!stats) await loadStats();
    const again = sd.announcedAt ? '\n\n' + t("L'avete già annunciata il {date}.", { date: fmtDate(sd.announcedAt) }) : '';
    if (!confirm(tn(stats.newsAudience, 'Mandare "{title}" come notifica a 1 persona? Toccandola si apre la prenotazione di quel giorno.', 'Mandare "{title}" come notifica a {n} persone? Toccandola si apre la prenotazione di quel giorno.', { title: sd.title }) + again)) return;
  }
  try {
    const r = await api(`/api/admin/specials/${sd.id}/announce`, { method: 'POST', body: { force } });
    toast(tn(r.delivered, 'Annunciata a 1 dispositivo 📣', 'Annunciata a {n} dispositivi 📣'));
    loadMenus();
  } catch (err) {
    if (err.data?.canForce && confirm(`${err.message}\n\n${t('Vuoi inviarla comunque?')}`)) return announceSpecial(sd, true);
    if (!err.data?.canForce) toast(err.message);
  }
}

init();
