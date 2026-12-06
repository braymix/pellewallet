import { $, api, toast, fmtDate, loadConfig } from '/common.js';

loadConfig();
let stream = null;
let scanning = false;
let current = null;

const show = (id) => ['login', 'scan', 'customer'].forEach((s) => $('#' + s).classList.toggle('hidden', s !== id));

async function init() {
  const { role, staffName } = await api('/api/session');
  if (!role) { show('login'); return $('#pin').focus(); }
  $('#who').textContent = staffName || 'Bancone';
  $('#logout').classList.remove('hidden');
  $('#to-libro').classList.remove('hidden');
  checkPending();
  startScan();
}

// Richieste di prenotazione da confermare: il numero compare sul pulsante del libro.
async function checkPending() {
  try {
    const { count } = await api('/api/staff/bookings/pending');
    $('#to-libro').textContent = count ? `📅 Prenotazioni · ${count} da confermare` : '📅 Prenotazioni';
    $('#to-libro').classList.toggle('secondary', !!count);
    $('#to-libro').classList.toggle('ghost', !count);
  } catch { /* riproviamo al prossimo giro */ }
}
setInterval(() => document.visibilityState === 'visible' && !$('#to-libro').classList.contains('hidden') && checkPending(), 60_000);

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-err').textContent = '';
  try {
    await api('/api/staff/login', { method: 'POST', body: { pin: $('#pin').value } });
    $('#pin').value = '';
    init();
  } catch (err) { $('#login-err').textContent = err.message; }
});

$('#logout').addEventListener('click', async (e) => {
  e.preventDefault();
  stopScan();
  // Chi esce dal bancone smette anche di ricevere le notifiche delle prenotazioni su questo telefono.
  const sub = await navigator.serviceWorker?.getRegistration().then((r) => r?.pushManager.getSubscription()).catch(() => null);
  if (sub) await api('/api/staff/push', { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {});
  await api('/api/logout', { method: 'POST' });
  location.reload();
});

// ---------------------------------------------------------------- scanner

async function startScan() {
  show('scan');
  current = null;
  if (scanning) return;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch {
    $('#scan-msg').textContent = 'Fotocamera non disponibile: scrivi il codice qui sotto.';
    return;
  }
  const video = $('#video');
  video.srcObject = stream;
  await video.play();
  scanning = true;

  const detector = 'BarcodeDetector' in window
    ? await BarcodeDetector.getSupportedFormats().then((f) => (f.includes('qr_code') ? new BarcodeDetector({ formats: ['qr_code'] }) : null)).catch(() => null)
    : null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const loop = async () => {
    if (!scanning) return;
    let text = null;
    try {
      if (video.readyState >= 2) {
        if (detector) {
          text = (await detector.detect(video))[0]?.rawValue;
        } else if (window.jsQR) {
          const w = (canvas.width = Math.min(640, video.videoWidth));
          const h = (canvas.height = Math.round(video.videoHeight * (w / video.videoWidth)));
          ctx.drawImage(video, 0, 0, w, h);
          text = window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' })?.data;
        }
      }
    } catch { /* frame non leggibile, riproviamo */ }
    if (text && /^PW:/i.test(text)) {
      navigator.vibrate?.(80);
      stopScan();
      return lookup(text);
    }
    setTimeout(loop, 200);
  };
  loop();
}

function stopScan() {
  scanning = false;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

$('#manual').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('#manual-code').value.trim();
  if (code) { stopScan(); lookup(code); }
});

// ---------------------------------------------------------------- cliente

async function lookup(raw) {
  // Il QR va al server intero (codice + firma a tempo); un codice digitato a mano solo ripulito.
  const text = /^PW:/i.test(raw) ? raw.trim() : raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  try {
    renderCustomer(await api(`/api/staff/customer/${encodeURIComponent(text)}`));
    $('#manual-code').value = '';
  } catch (err) {
    toast(err.status === 401 ? 'Sessione scaduta' : err.message);
    if (err.status === 401) return location.reload();
    startScan();
  }
}

const euro = (cents) => (cents / 100).toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
const pointsFor = (cents) => Math.floor((cents * (current?.rules.pointsPerEuro ?? 1)) / 100 + 1e-9);

/** "12,50" / "12.5" / "12" -> 1250 centesimi (null se non valido). */
function parseCents(text) {
  const t = String(text).trim().replace(/\s|€/g, '').replace(',', '.');
  if (!/^\d+(\.\d{0,2})?$/.test(t)) return null;
  return Math.round(parseFloat(t) * 100);
}

function renderCustomer(c) {
  // Le operazioni non ripetono la scansione: teniamo l'esito della prima lettura.
  c.scanVerified ??= current?.code === c.code ? current.scanVerified : false;
  current = c;
  show('customer');
  $('#c-name').textContent = c.name;
  $('#c-points').textContent = c.points;
  $('#c-meta').textContent = `Cliente dal ${fmtDate(c.memberSince, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  $('#c-badges').innerHTML = c.birthdayToday ? '<span class="badge">🎂 Oggi è il suo compleanno!</span>' : '';

  const warnings = [];
  if (!c.scanVerified) {
    warnings.push('⚠️ Codice scritto a mano o QR vecchio: controlla che la persona sia davvero quella della tessera.');
  }
  if (c.lastPurchaseSecondsAgo !== null && c.lastPurchaseSecondsAgo < 120) {
    warnings.push(`⚠️ Ha già avuto punti ${c.lastPurchaseSecondsAgo < 60 ? 'pochi secondi' : 'un minuto'} fa: attento a non segnare due volte lo stesso scontrino.`);
  }
  const warn = $('#c-warn');
  warn.textContent = warnings.join(' ');
  warn.classList.toggle('hidden', !warnings.length);
  updatePreview();

  // Omaggi a parte: benvenuto, compleanno.
  const box = $('#c-rewards');
  box.replaceChildren();
  for (const r of c.rewards) {
    const el = document.createElement('div');
    el.className = 'reward';
    el.innerHTML = '<div class="emoji">🎁</div><div style="flex:1"><strong></strong><span class="muted small"></span></div><button class="btn small">Usa ora</button>';
    el.querySelector('strong').textContent = r.label;
    el.querySelector('span').textContent = r.expiresAt ? `scade il ${fmtDate(r.expiresAt)}` : 'senza scadenza';
    el.querySelector('button').onclick = (e) => act(e.target, `/api/staff/reward/${r.id}/redeem`, {}, 'Omaggio riscattato ✓');
    box.append(el);
  }

  // Premi con i punti: attivi solo se bastano.
  const cat = $('#c-catalog');
  cat.replaceChildren();
  $('#c-catalog-box').classList.toggle('hidden', !c.catalog.length);
  for (const item of c.catalog) {
    const ready = c.points >= item.points;
    const el = document.createElement('div');
    el.className = 'prize' + (ready ? ' ready' : '');
    el.innerHTML = '<div class="emoji"></div><div class="body"><strong></strong><div class="muted small"></div></div><button class="btn small"></button>';
    el.querySelector('.emoji').textContent = item.emoji;
    el.querySelector('strong').textContent = item.title;
    el.querySelector('.muted').textContent = ready ? `${item.points} punti` : `${item.points} punti · ne mancano ${item.points - c.points}`;
    const btn = el.querySelector('button');
    btn.textContent = `−${item.points}`;
    btn.disabled = !ready;
    if (!ready) btn.className = 'btn ghost small';
    btn.onclick = (e) => {
      if (!confirm(`Riscattare ${item.emoji} ${item.title} per ${item.points} punti?`)) return;
      act(e.target, `/api/staff/customer/${c.code}/redeem`, { catalogId: item.id }, `${item.emoji} ${item.title}: buon appetito!`);
    };
    cat.append(el);
  }

  // Ultime operazioni, con "Annulla" nei primi minuti.
  const led = $('#c-ledger');
  led.replaceChildren();
  $('#c-ledger-box').classList.toggle('hidden', !c.ledger.length);
  for (const l of c.ledger) {
    const el = document.createElement('div');
    el.className = 'op' + (l.voided ? ' voided' : '');
    el.innerHTML = '<div><div class="what"></div><div class="muted small"></div></div><div style="display:flex;gap:8px;align-items:center"><span class="pts"></span></div>';
    el.querySelector('.what').textContent = l.kind === 'purchase' ? `Spesa ${euro(l.amountCents)}` : l.label || l.kind;
    el.querySelector('.muted').textContent = `${fmtDate(l.createdAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${l.staffName ? ' · ' + l.staffName : ''}`;
    const pts = el.querySelector('.pts');
    pts.textContent = `${l.points > 0 ? '+' : ''}${l.points}`;
    if (l.points > 0) pts.classList.add('plus');
    if (l.canUndo) {
      const b = document.createElement('button');
      b.className = 'btn ghost small';
      b.textContent = 'Annulla';
      b.onclick = (e) => {
        if (confirm('Annullare questa operazione?')) act(e.target, `/api/staff/ledger/${l.id}/undo`, {}, 'Operazione annullata');
      };
      el.lastChild.append(b);
    }
    led.append(el);
  }
}

/** Chiamata POST che restituisce la vista aggiornata del cliente. */
async function act(button, url, body, okMsg) {
  button.disabled = true;
  try {
    renderCustomer(await api(url, { method: 'POST', body }));
    toast(okMsg);
  } catch (err) {
    toast(err.message);
    button.disabled = false;
  }
}

function updatePreview() {
  const cents = parseCents($('#amount').value);
  const btn = $('#add-points');
  btn.disabled = !cents;
  btn.textContent = cents ? `Aggiungi ${pointsFor(cents)} punti (${euro(cents)})` : 'Aggiungi punti';
}
$('#amount').addEventListener('input', updatePreview);
document.querySelectorAll('.presets button').forEach((b) => b.addEventListener('click', () => {
  $('#amount').value = (Number(b.dataset.cents) / 100).toFixed(2).replace('.', ',');
  updatePreview();
}));

async function addPurchase(confirmed = false) {
  const cents = parseCents($('#amount').value);
  if (!cents || !current) return;
  const btn = $('#add-points');
  btn.disabled = true;
  try {
    const c = await api(`/api/staff/customer/${current.code}/purchase`, { method: 'POST', body: { amountCents: cents, confirmed } });
    $('#amount').value = '';
    renderCustomer(c);
    toast(c.unlocked ? `+${c.earned} punti · sbloccato ${c.unlocked.emoji} ${c.unlocked.title}!` : `+${c.earned} punti ✓`);
  } catch (err) {
    if (err.data?.needsConfirm && confirm(err.message)) return addPurchase(true);
    if (!err.data?.needsConfirm) toast(err.message);
    updatePreview();
  }
}

$('#purchase').addEventListener('submit', (e) => { e.preventDefault(); addPurchase(); });
$('#next').onclick = () => { $('#amount').value = ''; startScan(); };

init();
