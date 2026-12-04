import { $, api, toast, fmtDate, loadConfig } from '/common.js';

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
}));

// ---------------------------------------------------------------- panoramica

async function loadStats() {
  stats = await api('/api/admin/stats');
  const items = [
    [stats.customers, 'clienti iscritti'],
    [stats.withPush, 'con notifiche attive'],
    [stats.signups7d, 'nuovi negli ultimi 7 giorni'],
    [stats.stamps7d, 'caffè timbrati in 7 giorni'],
    [stats.redeemed30d, 'omaggi riscattati in 30 giorni'],
    [stats.pendingRewards, 'omaggi ancora da usare'],
  ];
  $('#stats').innerHTML = items.map(([v, l]) => `<div class="stat"><b>${Number(v)}</b><span>${l}</span></div>`).join('');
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
    el.children[2].textContent = `${fmtDate(a.created_at, { day: 'numeric', month: 'short', year: 'numeric' })} · ${a.recipients} destinatari · ${a.delivered} consegnate`;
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
    el.querySelector('.badge').textContent = `${c.stamps} ☕`;
    const bday = c.birth_month ? ` · 🎂 ${c.birth_day}/${c.birth_month}` : '';
    el.querySelector('.muted').textContent = `${c.code}${c.email ? ' · ' + c.email : ''}${bday} · ${c.has_push ? '🔔' : '🔕'}${c.news_opt_in ? '' : ' · no novità'} · dal ${fmtDate(c.created_at, { day: 'numeric', month: 'short', year: 'numeric' })}`;
    el.querySelector('button').onclick = async () => {
      // Per chi ha cambiato telefono: mandategli questo link (WhatsApp, email...).
      try { await navigator.clipboard.writeText(c.cardLink); toast('Link copiato: mandalo al cliente'); }
      catch { prompt('Link della tessera:', c.cardLink); }
    };
    box.append(el);
  }
}

init();
