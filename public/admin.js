import { $, api, toast, fmtDate, loadConfig } from '/common.js';

const euro = (cents) => (cents / 100).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
const num = (v) => Number(String(v).trim().replace(',', '.'));
const fmtNum = (n) => String(n).replace('.', ',');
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
}));

// ---------------------------------------------------------------- panoramica

async function loadStats() {
  stats = await api('/api/admin/stats');
  const items = [
    [stats.customers, 'clienti iscritti'],
    [stats.withPush, 'con notifiche attive'],
    [stats.signups7d, 'nuovi negli ultimi 7 giorni'],
    [euro(stats.spent7dCents), 'spesa registrata in 7 giorni'],
    [stats.points30d, 'punti dati in 30 giorni'],
    [stats.redeemed30d, 'premi e omaggi usati in 30 giorni'],
    [stats.pendingRewards, 'omaggi ancora da usare'],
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
  $('#audience').textContent = `La riceveranno ${stats.newsAudience} persone.` +
    (stats.lastAnnouncementAt ? ` Ultima novità inviata il ${fmtDate(stats.lastAnnouncementAt)}.` : '');
}

// ---------------------------------------------------------------- novità

const syncPreview = () => {
  $('#p-title').textContent = $('#a-title').value || 'Titolo';
  $('#p-body').textContent = $('#a-body').value || 'Messaggio';
  $('#a-title-n').textContent = `${$('#a-title').value.length}/60`;
  $('#a-body-n').textContent = `${$('#a-body').value.length}/180`;
};
$('#a-title').addEventListener('input', syncPreview);
$('#a-body').addEventListener('input', syncPreview);

async function sendAnnouncement(force = false) {
  const body = { title: $('#a-title').value, body: $('#a-body').value, force };
  try {
    const r = await api('/api/admin/announce', { method: 'POST', body });
    toast(`Inviata a ${r.delivered} dispositivi 📣`);
    $('#a-title').value = $('#a-body').value = '';
    syncPreview();
    loadHistory();
    loadStats();
  } catch (err) {
    if (err.data?.canForce && confirm(`${err.message}\n\nVuoi inviarla comunque?`)) return sendAnnouncement(true);
    $('#a-err').textContent = err.data?.canForce ? '' : err.message;
  }
}

$('#announce').addEventListener('submit', (e) => {
  e.preventDefault();
  $('#a-err').textContent = '';
  if (!stats) return;
  if (confirm(`Inviare la novità a ${stats.newsAudience} persone?`)) sendAnnouncement();
});

async function loadHistory() {
  if (!stats) await loadStats();
  const rows = await api('/api/admin/announcements');
  const box = $('#history');
  box.replaceChildren();
  if (!rows.length) box.innerHTML = '<p class="muted">Ancora nessuna.</p>';
  for (const a of rows) {
    const el = document.createElement('div');
    el.className = 'list-item';
    el.innerHTML = '<strong></strong><div class="small"></div><div class="muted small"></div>';
    el.querySelector('strong').textContent = a.title;
    el.children[1].textContent = a.body;
    el.children[2].textContent = `${fmtDate(a.created_at, { day: 'numeric', month: 'short', year: 'numeric' })} · ${a.recipients} destinatari · ${a.delivered} consegnate`
      + (a.deleted_at ? ` · eliminata il ${fmtDate(a.deleted_at)}` : '');
    if (a.deleted_at) {
      el.style.opacity = '.5';
    } else {
      const del = document.createElement('button');
      del.className = 'btn danger small';
      del.style.marginTop = '6px';
      del.textContent = 'Elimina';
      del.onclick = async () => {
        if (!confirm(`Eliminare "${a.title}"?\n\nSparisce dalle tessere di tutti. Chi l'ha già ricevuta sul telefono la vede sparire quando riapre la tessera.`)) return;
        try {
          await api(`/api/admin/announcements/${a.id}`, { method: 'DELETE' });
          toast('Novità eliminata');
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
  if (!rows.length) box.innerHTML = '<p class="muted">Nessun cliente trovato.</p>';
  for (const c of rows) {
    const el = document.createElement('div');
    el.className = 'list-item';
    el.innerHTML = '<div style="display:flex;justify-content:space-between;gap:8px"><strong></strong><span class="badge"></span></div><div class="muted small"></div><button class="btn ghost small" style="margin-top:6px">Copia link tessera</button>';
    el.querySelector('strong').textContent = c.name;
    el.querySelector('.badge').textContent = `${c.points} punti`;
    const bday = c.birth_month ? ` · 🎂 ${c.birth_day}/${c.birth_month}` : '';
    el.querySelector('.muted').textContent = `${c.code}${c.email ? ' · ' + c.email : ''}${bday} · ${c.has_push ? '🔔' : '🔕'}${c.news_opt_in ? '' : ' · no novità'} · dal ${fmtDate(c.created_at, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const adj = document.createElement('button');
    adj.className = 'btn ghost small';
    adj.style.margin = '6px 0 0 6px';
    adj.textContent = 'Correggi punti';
    adj.onclick = async () => {
      const pts = Number(prompt(`Quanti punti aggiungere a ${c.name}? (negativo per toglierli)`, ''));
      if (!Number.isInteger(pts) || !pts) return;
      const note = prompt('Motivo (lo vede anche il cliente):', pts > 0 ? 'Regalo dei proprietari' : 'Correzione');
      if (note === null) return;
      try {
        await api(`/api/admin/customers/${c.id}/adjust`, { method: 'POST', body: { points: pts, note } });
        toast('Punti aggiornati');
        loadCustomers();
      } catch (err) { toast(err.message); }
    };
    el.append(adj);
    el.querySelector('button').onclick = async () => {
      // Per chi ha cambiato telefono: mandategli questo link (WhatsApp, email...).
      try { await navigator.clipboard.writeText(c.cardLink); toast('Link copiato: mandalo al cliente'); }
      catch { prompt('Link della tessera:', c.cardLink); }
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
    ? `Con queste regole, per ${coffee.emoji} ${coffee.title} servono ${euro(Math.ceil((coffee.points / rules.pointsPerEuro) * 100))} di spesa.`
    : '';

  const box = $('#catalog');
  box.replaceChildren();
  for (const item of catalog) {
    const el = document.createElement('form');
    el.className = 'inline-form list-item';
    if (!item.active) el.style.opacity = '.5';
    el.innerHTML = '<input type="text" name="emoji" aria-label="Emoji"><input type="text" name="title" aria-label="Nome"><input type="text" name="points" inputmode="numeric" aria-label="Punti">'
      + '<div style="grid-column:1/-1;display:flex;gap:8px"><button class="btn small">Salva</button><button type="button" class="btn ghost small"></button></div>';
    const f = el.elements;
    f.emoji.value = item.emoji;
    f.title.value = item.title;
    f.points.value = item.points;
    const toggle = el.querySelector('button[type=button]');
    toggle.textContent = item.active ? 'Disattiva' : 'Riattiva';
    const save = async (active) => {
      try {
        await api(`/api/admin/catalog/${item.id}`, { method: 'PUT', body: { emoji: f.emoji.value, title: f.title.value, points: Number(f.points.value), active } });
        toast('Premio salvato');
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
    toast('Regole salvate');
    loadLoyalty();
  } catch (err) { toast(err.message); }
});

$('#new-prize').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/catalog', { method: 'POST', body: { emoji: $('#np-emoji').value, title: $('#np-title').value, points: Number($('#np-points').value) } });
    $('#np-title').value = $('#np-points').value = '';
    toast('Premio aggiunto');
    loadLoyalty();
  } catch (err) { toast(err.message); }
});

// ---------------------------------------------------------------- movimenti

async function loadLedger() {
  const rows = await api('/api/admin/ledger');
  const box = $('#ledger');
  box.replaceChildren();
  if (!rows.length) box.innerHTML = '<p class="muted">Ancora nessuna operazione.</p>';
  for (const l of rows) {
    const el = document.createElement('div');
    el.className = 'op' + (l.voided ? ' voided' : '');
    el.innerHTML = '<div><div><strong></strong> · <span class="what"></span></div><div class="muted small"></div></div><div style="display:flex;gap:8px;align-items:center"><span class="pts"></span></div>';
    el.querySelector('strong').textContent = l.customerName;
    el.querySelector('.what').textContent = l.kind === 'purchase' ? `spesa ${euro(l.amountCents)}` : l.label || l.kind;
    el.querySelector('.muted').textContent = `${when(l.createdAt)} · ${l.staffName || '—'}${l.voided ? ` · annullata da ${l.voidedBy}` : ''}`;
    const pts = el.querySelector('.pts');
    pts.textContent = `${l.points > 0 ? '+' : ''}${l.points}`;
    if (l.points > 0) pts.classList.add('plus');
    if (!l.voided) {
      const b = document.createElement('button');
      b.className = 'btn ghost small';
      b.textContent = 'Annulla';
      b.onclick = async () => {
        if (!confirm(`Annullare questa operazione di ${l.customerName}?`)) return;
        try { await api(`/api/admin/ledger/${l.id}/undo`, { method: 'POST' }); toast('Annullata'); loadLedger(); }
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
    ? '⚠️ Ora al bancone si entra con il PIN condiviso. Aggiungete un PIN per ogni persona: ogni operazione resterà firmata e il PIN condiviso smetterà di funzionare.'
    : 'Ogni persona entra al bancone con il suo PIN e firma le operazioni. Il PIN condiviso è disattivato.';
  const box = $('#staff-list');
  box.replaceChildren();
  for (const p of staff) {
    const el = document.createElement('div');
    el.className = 'op';
    if (!p.active) el.style.opacity = '.5';
    el.innerHTML = '<div><strong></strong><div class="muted small"></div></div><div style="display:flex;gap:6px"></div>';
    el.querySelector('strong').textContent = p.name;
    el.querySelector('.muted').textContent = p.active ? `${p.ops30d} operazioni in 30 giorni` : 'disattivato';
    const actions = el.lastChild;
    const mk = (label, fn) => { const b = document.createElement('button'); b.className = 'btn ghost small'; b.textContent = label; b.onclick = fn; actions.append(b); };
    const update = async (body, msg) => {
      try { await api(`/api/admin/staff/${p.id}`, { method: 'PUT', body }); toast(msg); loadStaff(); }
      catch (err) { toast(err.message); }
    };
    if (p.active) {
      mk('Cambia PIN', () => { const pin = prompt(`Nuovo PIN per ${p.name} (4-8 cifre):`); if (pin) update({ pin }, 'PIN cambiato'); });
      mk('Disattiva', () => confirm(`Disattivare ${p.name}? Verrà disconnesso subito.`) && update({ active: false }, 'Disattivato'));
    } else {
      mk('Riattiva', () => { const pin = prompt(`Nuovo PIN per ${p.name} (4-8 cifre):`); if (pin) update({ active: true, pin }, 'Riattivato'); });
    }
    box.append(el);
  }
}

$('#new-staff').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/staff', { method: 'POST', body: { name: $('#ns-name').value, pin: $('#ns-pin').value } });
    $('#ns-name').value = $('#ns-pin').value = '';
    toast('Aggiunto');
    loadStaff();
  } catch (err) { toast(err.message); }
});

init();
