import { $, api, toast, fmtDate, loadConfig, registerSW, calendarButtons, t, tn, tm, locale, dayLabel, capitalize } from '/common.js';

const token = localStorage.getItem('pw_token');
let me = null;

registerSW();
loadConfig();

const REWARD_EMOJI = { welcome: '🎁', stamps: '☕', birthday: '🎂' };
const euro = (cents) => (cents / 100).toLocaleString(locale, { style: 'currency', currency: 'EUR' });

function render(data) {
  const prev = me;
  me = data;
  $('#who').textContent = data.name;
  $('#points').textContent = data.points;

  // Barra verso il prossimo premio non ancora raggiunto.
  const next = data.catalog.find((i) => i.points > data.points);
  if (next) {
    const prevStep = [...data.catalog].reverse().find((i) => i.points <= data.points)?.points ?? 0;
    $('#bar').style.width = `${Math.max(4, ((data.points - prevStep) / (next.points - prevStep)) * 100)}%`;
    $('#progress').textContent = tn(next.points - data.points, 'Ancora 1 punto per {prize}', 'Ancora {n} punti per {prize}', { prize: `${next.emoji} ${t(next.title)}` });
  } else {
    $('#bar').style.width = '100%';
    $('#progress').textContent = data.catalog.length ? t('Puoi scegliere qualsiasi premio! 🎉') : '';
  }

  const per = data.pointsPerEuro;
  $('#rules').textContent = tn(per, '1 punto per ogni euro speso.', '{n} punti per ogni euro speso.') + ' ' + t('Chiedi il premio al bancone quando vuoi.')
    + (data.pointsExpiryMonths ? ' ' + tn(data.pointsExpiryMonths, 'I punti restano tuoi finché passi a trovarci almeno una volta al mese.', 'I punti restano tuoi finché passi a trovarci almeno una volta ogni {n} mesi.') : '');
  const cat = $('#catalog');
  cat.replaceChildren();
  for (const item of data.catalog) {
    const ready = data.points >= item.points;
    const el = document.createElement('div');
    el.className = 'prize' + (ready ? ' ready' : '');
    el.innerHTML = '<div class="emoji"></div><div class="body"><strong></strong><div class="muted small"></div><div class="bar"><i></i></div></div>';
    el.querySelector('.emoji').textContent = item.emoji;
    el.querySelector('strong').textContent = t(item.title);
    el.querySelector('.muted').textContent = tn(item.points, '1 punto', '{n} punti') + ' · '
      + (ready ? t('disponibile, chiedilo al bancone!') : tn(item.points - data.points, 'ne manca 1', 'ne mancano {n}'));
    el.querySelector('.bar i').style.width = `${Math.min(100, (data.points / item.points) * 100)}%`;
    cat.append(el);
  }

  const hist = $('#history');
  hist.replaceChildren();
  $('#history-empty').classList.toggle('hidden', !!data.history.length);
  for (const l of data.history) {
    const el = document.createElement('div');
    el.className = 'op' + (l.voided ? ' voided' : '');
    el.innerHTML = '<div><div></div><div class="muted small"></div></div><span class="pts"></span>';
    el.firstChild.firstChild.textContent = l.kind === 'purchase' ? t('Spesa {amount}', { amount: euro(l.amountCents) }) : tm(l.label || '');
    el.querySelector('.muted').textContent = fmtDate(l.createdAt, { day: 'numeric', month: 'short', year: 'numeric' }) + (l.voided ? ' · ' + t('annullato') : '');
    const pts = el.querySelector('.pts');
    pts.textContent = `${l.points > 0 ? '+' : ''}${l.points}`;
    if (l.points > 0) pts.classList.add('plus');
    hist.append(el);
  }

  // Omaggi da riscattare: nella schermata Notifiche, con un richiamo sulla tessera.
  const rw = $('#vouchers');
  rw.replaceChildren();
  $('#vouchers-box').classList.toggle('hidden', !data.rewards.length);
  for (const r of data.rewards) {
    const el = document.createElement('div');
    el.className = 'reward';
    el.innerHTML = '<div class="emoji"></div><div><strong></strong><span class="muted small"></span></div>';
    el.querySelector('.emoji').textContent = REWARD_EMOJI[r.kind] || '🎁';
    el.querySelector('strong').textContent = r.label;
    el.querySelector('span').textContent = r.expiresAt
      ? t('Mostra il QR al bancone · valido fino al {date}', { date: fmtDate(r.expiresAt) })
      : t('Mostra il QR al bancone');
    rw.append(el);
  }
  const chip = $('#voucher-chip');
  chip.classList.toggle('hidden', !data.rewards.length);
  chip.innerHTML = '<span></span><span aria-hidden="true">←</span>';
  chip.firstChild.textContent = data.rewards.length === 1
    ? t('🎁 Hai un omaggio da usare: {label}', { label: data.rewards[0].label })
    : tn(data.rewards.length, '🎁 Hai 1 omaggio da usare', '🎁 Hai {n} omaggi da usare');

  renderInbox(data.inbox);
  renderBookings(data.bookings);
  renderSpecials(data.specials);

  $('#code').textContent = data.code.replace(/(.{4})/, '$1 ');
  $('#save-form').classList.toggle('hidden', data.hasPassword);
  $('#saved').classList.toggle('hidden', !data.hasPassword);
  if (data.hasPassword) $('#saved-email').textContent = data.email;
  else if (!prev && data.email) $('#save-email').value = data.email;
  $('#newsOptIn').checked = data.newsOptIn;
  $('#stats').textContent = t('Con noi dal {date}', { date: fmtDate(data.memberSince, { day: 'numeric', month: 'long', year: 'numeric' }) });

  closeRemovedNews(data.removedNews);

  if (prev) {
    if (data.rewards.length > prev.rewards.length) toast(t('🎉 Hai un nuovo omaggio!'));
    else if (data.rewards.length < prev.rewards.length) toast(t('Buon caffè! ☕'));
    else if (data.points > prev.points) toast(tn(data.points - prev.points, '+1 punto ✨', '+{n} punti ✨'));
    else if (data.points < prev.points) toast(t('Premio riscattato: buon appetito! 🎁'));
    const confirmed = data.bookings.find((b) => b.status === 'confirmed' && prev.bookings?.some((p) => p.token === b.token && p.status === 'pending'));
    if (confirmed) toast(t('Prenotazione confermata per le {time} ✅', { time: confirmed.time }));
  }
}

const INBOX_EMOJI = { welcome: '👋', birthday: '🎂', unlocked: '✨', expiry: '⏳', expired: '⌛', gift: '🎁', news: '📣', booking: '📅' };

const BOOKING_STATUS = {
  pending: t('⏳ In attesa di conferma'), confirmed: t('✅ Confermata'), arrived: t('🙂 Grazie della visita'),
  noshow: t('Non vi abbiamo visto'), cancelled: t('Disdetta'), rejected: t('❌ Non disponibile'),
};

function renderSpecials(list) {
  $('#card-specials-box').classList.toggle('hidden', !list.length);
  $('#card-specials').replaceChildren(...list.map((sd) => {
    const row = document.createElement('a');
    row.className = 'special-mini';
    row.href = `/prenota?d=${sd.date}${sd.serviceId ? `&s=${sd.serviceId}` : ''}`;
    row.innerHTML = '<span class="thumb">⭐</span><span class="txt"><strong></strong><span class="when"></span></span><span class="go"></span>';
    row.querySelector('.go').textContent = t('Prenota ›');
    if (sd.photo) row.querySelector('.thumb').replaceChildren(Object.assign(document.createElement('img'), { src: sd.photo, alt: '', loading: 'lazy' }));
    const day = dayLabel(sd.date, 'short');
    row.querySelector('.when').textContent = day + (sd.service ? ` · ${t(sd.service)}` : '');
    row.querySelector('strong').textContent = sd.title;
    return row;
  }));
}

function renderBookings(list) {
  $('#my-bookings-box').classList.toggle('hidden', !list.length);
  const box = $('#my-bookings');
  box.replaceChildren();
  for (const b of list) {
    const el = document.createElement('div');
    el.className = 'op' + (['cancelled', 'rejected'].includes(b.status) ? ' voided' : '');
    el.innerHTML = '<div><strong></strong><div class="muted small"></div><div class="small"></div></div><div></div>';
    const day = dayLabel(b.date);
    el.querySelector('strong').textContent = capitalize(t('{day} alle {time}', { day, time: b.time }));
    el.querySelector('.muted').textContent = `${t(b.service)} · ${tn(b.party, '1 persona', '{n} persone')}`;
    el.querySelector('.small:not(.muted)').textContent = BOOKING_STATUS[b.status] || b.status;
    if (b.canCancel) {
      // Pulsanti in riga sotto la prenotazione: sul telefono non c'è spazio di fianco.
      el.style.display = 'block';
      el.lastChild.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px';
      el.lastChild.append(...calendarButtons(b, me.businessName));
      const c = document.createElement('button');
      c.className = 'btn ghost small';
      c.textContent = t('Disdici');
      c.onclick = async () => {
        if (!confirm(t('Disdire la prenotazione di {day} alle {time}?', { day, time: b.time }))) return;
        try {
          await api(`/api/booking/${b.token}/cancel`, { method: 'POST' });
          toast(t('Prenotazione disdetta. Grazie di averci avvisato!'));
          refresh();
        } catch (err) { toast(err.message); }
      };
      el.lastChild.append(c);
    }
    box.append(el);
  }
}

function renderInbox(items) {
  me.inbox = items;
  const unread = items.filter((m) => !m.read).length;
  const dot = $('#unread');
  dot.textContent = unread > 9 ? '9+' : unread;
  dot.classList.toggle('hidden', !unread);
  $('#read-all').classList.toggle('hidden', !unread);
  $('#inbox-empty').classList.toggle('hidden', !!items.length);

  const box = $('#inbox');
  box.replaceChildren();
  for (const m of items) {
    const el = document.createElement('article');
    el.className = 'msg ' + (m.read ? 'read' : 'unread');
    el.innerHTML = '<div class="emoji"></div><div class="body"><strong></strong><p></p><div class="meta"><span class="muted small"></span><button class="linklike"></button></div></div>';
    el.querySelector('.emoji').textContent = INBOX_EMOJI[m.kind] || '🔔';
    el.querySelector('strong').textContent = m.title;
    el.querySelector('p').textContent = m.body;
    el.querySelector('.muted').textContent = (m.kind === 'news' ? t('Novità') + ' · ' : '') + fmtDate(m.createdAt, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const btn = el.querySelector('button');
    btn.textContent = m.read ? t('Segna da leggere') : t('✓ Segna come letta');
    btn.onclick = () => markRead([m.id], !m.read);
    // Novità con un link (es. una giornata speciale da prenotare).
    if (m.url) {
      const a = document.createElement('a');
      a.className = 'btn secondary small';
      a.style.marginTop = '8px';
      a.href = m.url;
      a.textContent = m.url.startsWith('/prenota') ? t('📅 Prenota questa giornata') : t('Apri');
      a.onclick = () => markRead([m.id], true);
      el.querySelector('.body').append(a);
    }
    box.append(el);
  }
}

async function markRead(ids, read = true) {
  try {
    const body = ids === 'all' ? { all: true } : { ids, read };
    const { inbox } = await api('/api/me/inbox/read', { token, method: 'POST', body });
    renderInbox(inbox);
  } catch { toast(t('Non riesco a salvare, riprova')); }
}
$('#read-all').addEventListener('click', () => markRead('all'));

// Una notifica già arrivata non si può ritirare dal server: la chiudiamo qui se è ancora nella tendina.
async function closeRemovedNews(ids) {
  if (!ids?.length) return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const tags = new Set(ids.map((id) => `news-${id}`));
    for (const n of (await reg?.getNotifications?.()) ?? []) if (tags.has(n.tag)) n.close();
  } catch { /* non supportato: pazienza */ }
}

async function refresh() {
  try {
    render(await api('/api/me', { token }));
  } catch (err) {
    if (err.status === 401) {
      localStorage.removeItem('pw_token');
      location.replace('/');
    }
  }
}

// Il QR richiede il token nell'header: lo carichiamo come blob. Il server lo firma con l'ora
// e vale 90 secondi, quindi lo rinnoviamo ogni 30 (uno screenshot smette presto di funzionare).
async function loadQr() {
  try {
    const r = await fetch('/api/me/qr.svg', { headers: { 'x-card-token': token }, cache: 'no-store' });
    if (!r.ok) return;
    const old = $('#qr').src;
    $('#qr').src = URL.createObjectURL(await r.blob());
    if (old.startsWith('blob:')) URL.revokeObjectURL(old);
  } catch { /* offline: resta il QR precedente */ }
}
loadQr();
setInterval(() => document.visibilityState === 'visible' && loadQr(), 30_000);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && loadQr());

// ---------------------------------------------------------------- schermate

const pager = $('#pager');
const pages = [...document.querySelectorAll('.page')].map((p) => p.dataset.page);
const HASH_ALIAS = { news: 'notifiche' };
let current = 'tessera';

function goTo(name, smooth = true) {
  const i = pages.indexOf(HASH_ALIAS[name] || name);
  if (i < 0) return;
  pager.scrollTo({ left: i * pager.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
  setActive(pages[i]);
}

function setActive(name) {
  if (name === current && document.querySelector('.tabbar .active')) return;
  current = name;
  document.querySelectorAll('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.go === name));
  history.replaceState(null, '', `/card?t=${encodeURIComponent(token)}${name === 'tessera' ? '' : '#' + name}`);
}

let scrollTimer;
pager.addEventListener('scroll', () => {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => setActive(pages[Math.round(pager.scrollLeft / pager.clientWidth)]), 60);
}, { passive: true });
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => goTo(b.dataset.go)));
addEventListener('resize', () => goTo(current, false));
addEventListener('hashchange', () => goTo(location.hash.slice(1) || 'tessera'));

goTo(location.hash.slice(1) || 'tessera', false);
await refresh();

// Mentre la tessera è aperta al bancone si aggiorna da sola dopo ogni operazione.
setInterval(() => document.visibilityState === 'visible' && refresh(), 5000);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refresh());
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type !== 'refresh') return;
  refresh();
  if (e.data.hash) goTo(e.data.hash.slice(1));
});

// ---------------------------------------------------------------- notifiche e installazione

const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function b64ToBytes(b64) {
  const s = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

function setNotifState(state) {
  const btn = $('#enable-push');
  btn.classList.remove('hidden');
  btn.disabled = false;
  if (state === 'on') {
    $('#notif-text').textContent = t('✅ Notifiche attive. Ti scriviamo solo per premi, compleanno e novità belle.');
    btn.textContent = t('Prova una notifica');
    btn.className = 'btn ghost';
    btn.onclick = () => api('/api/me/test-push', { token, method: 'POST' }).then(() => toast(t('Inviata!')));
  } else if (state === 'denied') {
    $('#notif-text').textContent = t('Le notifiche sono bloccate nelle impostazioni del browser. Puoi riattivarle da lì quando vuoi.');
    btn.classList.add('hidden');
  } else if (state === 'ios') {
    $('#ios-hint').classList.remove('hidden');
    btn.classList.add('hidden');
  } else if (state === 'unsupported') {
    $('#notif-text').textContent = t('Questo browser non supporta le notifiche. Niente paura: la tessera funziona lo stesso!');
    btn.classList.add('hidden');
  } else {
    btn.textContent = t('Attiva le notifiche');
    btn.className = 'btn';
    btn.onclick = enablePush;
  }
}

async function enablePush() {
  const btn = $('#enable-push');
  btn.disabled = true;
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return setNotifState(perm === 'denied' ? 'denied' : 'off');
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await api('/api/vapid');
    const sub = (await reg.pushManager.getSubscription())
      || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) }));
    await api('/api/me/push', { token, method: 'POST', body: sub.toJSON() });
    setNotifState('on');
    toast(t('Notifiche attive 🔔'));
  } catch (err) {
    console.error(err);
    toast(t('Non siamo riusciti ad attivare le notifiche'));
    setNotifState('off');
  }
}

async function initNotifications() {
  if (!pushSupported) return setNotifState(isIOS && !standalone ? 'ios' : 'unsupported');
  if (Notification.permission === 'denied') return setNotifState('denied');
  if (Notification.permission === 'granted') {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      // Ri-sincronizza: il browser a volte rinnova l'iscrizione.
      api('/api/me/push', { token, method: 'POST', body: sub.toJSON() }).catch(() => {});
      return setNotifState('on');
    }
  }
  setNotifState('off');
}
initNotifications();

// Android/Chrome: proposta di installazione.
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  $('#install').classList.remove('hidden');
});
$('#install').addEventListener('click', async () => {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice;
  installEvent = null;
  $('#install').classList.add('hidden');
});

// ---------------------------------------------------------------- email e password

$('#save-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.submitter;
  $('#save-err').textContent = '';
  btn.disabled = true;
  try {
    await api('/api/me/credentials', { token, method: 'POST', body: { email: $('#save-email').value, password: $('#save-password').value } });
    $('#save-password').value = '';
    toast(t('Tessera salvata 🔒'));
    await refresh();
  } catch (err) { $('#save-err').textContent = err.message; }
  btn.disabled = false;
});

// ---------------------------------------------------------------- preferenze

$('#newsOptIn').addEventListener('change', async (e) => {
  await api('/api/me/prefs', { token, method: 'POST', body: { newsOptIn: e.target.checked } });
  toast(e.target.checked ? t('Ti terremo aggiornato 🙂') : t('Niente novità, solo omaggi e compleanno'));
});

// Esci: la tessera resta valida, solo questo telefono la dimentica (e smette di ricevere le notifiche).
$('#logout').addEventListener('click', async () => {
  const msg = me?.hasPassword
    ? t('Vuoi uscire dalla tessera su questo telefono? La ritrovi con {email} e la tua password.', { email: me.email })
    : t('Vuoi uscire dalla tessera su questo telefono?') + '\n\n' + t('Attenzione: non hai impostato email e password, quindi poi non potrai ritrovarla da solo. Ti conviene prima salvarla qui sopra.');
  if (!confirm(msg)) return;
  const sub = await navigator.serviceWorker?.ready.then((r) => r.pushManager?.getSubscription()).catch(() => null);
  if (sub) {
    await api('/api/me/push', { token, method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  localStorage.removeItem('pw_token');
  localStorage.setItem('pw_exited', token);
  location.replace('/');
});

$('#delete').addEventListener('click', async () => {
  if (!confirm(t('Vuoi davvero cancellare la tessera? Punti e omaggi andranno persi.'))) return;
  await api('/api/me', { token, method: 'DELETE' });
  const sub = await navigator.serviceWorker?.ready.then((r) => r.pushManager?.getSubscription()).catch(() => null);
  await sub?.unsubscribe().catch(() => {});
  localStorage.removeItem('pw_token');
  location.replace('/');
});
