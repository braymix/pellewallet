import { $, api, toast, fmtDate, loadConfig } from '/common.js';

loadConfig();
let stream = null;
let scanning = false;
let current = null;

const show = (id) => ['login', 'scan', 'customer'].forEach((s) => $('#' + s).classList.toggle('hidden', s !== id));

async function init() {
  const { role } = await api('/api/session');
  if (!role) { show('login'); return $('#pin').focus(); }
  $('#logout').classList.remove('hidden');
  startScan();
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

$('#logout').addEventListener('click', async (e) => {
  e.preventDefault();
  stopScan();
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

function renderCustomer(c) {
  // Timbri e riscatti non ripetono la scansione: teniamo l'esito della prima lettura.
  c.scanVerified ??= current?.code === c.code ? current.scanVerified : false;
  current = c;
  show('customer');
  $('#c-name').textContent = c.name;
  $('#c-stamps').textContent = c.stamps;
  $('#c-n').textContent = c.stampsForReward;
  $('#c-meta').textContent = `Cliente dal ${fmtDate(c.memberSince, { day: 'numeric', month: 'short', year: 'numeric' })} · ${c.totalStamps} caffè in tutto`;
  $('#c-badges').innerHTML = c.birthdayToday ? '<span class="badge">🎂 Oggi è il suo compleanno!</span>' : '';

  const warnings = [];
  if (!c.scanVerified) {
    warnings.push('⚠️ Codice scritto a mano o QR vecchio: controlla che la persona sia davvero quella della tessera.');
  }
  if (c.lastStampSecondsAgo !== null && c.lastStampSecondsAgo < 120) {
    warnings.push(`⚠️ Timbrato ${c.lastStampSecondsAgo < 60 ? 'pochi secondi' : 'un minuto'} fa — stai attento a non timbrare due volte.`);
  }
  const warn = $('#c-warn');
  warn.textContent = warnings.join(' ');
  warn.classList.toggle('hidden', !warnings.length);

  const box = $('#c-rewards');
  box.replaceChildren();
  for (const r of c.rewards) {
    const el = document.createElement('div');
    el.className = 'reward';
    el.innerHTML = '<div class="emoji">🎁</div><div style="flex:1"><strong></strong><span class="muted small"></span></div><button class="btn small">Usa ora</button>';
    el.querySelector('strong').textContent = r.label;
    el.querySelector('span').textContent = r.expiresAt ? `scade il ${fmtDate(r.expiresAt)}` : 'senza scadenza';
    el.querySelector('button').onclick = async (e) => {
      e.target.disabled = true;
      try {
        renderCustomer(await api(`/api/staff/reward/${r.id}/redeem`, { method: 'POST' }));
        toast('Omaggio riscattato ✓');
      } catch (err) { toast(err.message); e.target.disabled = false; }
    };
    box.append(el);
  }
}

async function stamp(count) {
  if (!current) return;
  document.querySelectorAll('#customer button').forEach((b) => (b.disabled = true));
  try {
    const c = await api(`/api/staff/customer/${current.code}/stamp`, { method: 'POST', body: { count } });
    renderCustomer({ ...c, lastStampSecondsAgo: null });
    toast(c.earned ? '🎉 Tessera completata: omaggio sbloccato!' : count > 0 ? `Timbro aggiunto (+${count})` : 'Timbro tolto');
  } catch (err) { toast(err.message); }
  document.querySelectorAll('#customer button').forEach((b) => (b.disabled = false));
}

$('#stamp1').onclick = () => stamp(1);
$('#stamp2').onclick = () => stamp(2);
$('#unstamp').onclick = () => stamp(-1);
$('#next').onclick = () => startScan();

init();
