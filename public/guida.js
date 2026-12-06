import { $, loadConfig, registerSW, t, lang } from '/common.js';

// La guida è docs/MANUALE.md: qui si trasforma in pagina e si mostra una parte alla volta.
registerSW();
loadConfig().catch(() => {});

const back = $('#back');
if (document.referrer && new URL(document.referrer).origin === location.origin) {
  back.onclick = (e) => { e.preventDefault(); history.back(); };
} else {
  back.href = localStorage.getItem('pw_token') ? '/card' : '/';
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// Come GitHub: minuscole, via la punteggiatura, spazi in trattini ("1. Per i clienti" → "1-per-i-clienti").
const slug = (t) => t.toLowerCase().replace(/[^\p{L}\p{N} -]/gu, '').trim().replace(/ /g, '-');

function inline(t) {
  return esc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, text, href) => {
      if (!/^(#|\/|https:\/\/)/.test(href)) return text; // link al repository: solo il testo
      return `<a href="${href}">${text}</a>`;
    });
}

function render(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  let html = '';
  let i = 0;
  const isList = (l) => /^\s*([-*]|\d+\.)\s+/.test(l);
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))) {
      const n = m[1].length;
      html += `<h${n} id="${slug(m[2])}">${inline(m[2])}</h${n}>`;
      i++;
    } else if (/^---+$/.test(l.trim())) {
      html += '<hr>';
      i++;
    } else if (l.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const [head, , ...body] = rows;
      html += '<div class="md-table"><table><thead><tr>' + cells(head).map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>'
        + body.map((r) => '<tr>' + cells(r).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>';
    } else if (l.startsWith('>')) {
      const q = [];
      while (i < lines.length && lines[i].startsWith('>')) q.push(lines[i++].replace(/^>\s?/, ''));
      html += `<blockquote>${q.map(inline).join('<br>')}</blockquote>`;
    } else if (isList(l)) {
      // Elenchi, anche annidati di un livello (righe rientrate).
      const block = [];
      while (i < lines.length && (isList(lines[i]) || (lines[i].startsWith('  ') && lines[i].trim()))) block.push(lines[i++]);
      html += list(block);
    } else {
      const p = [];
      while (i < lines.length && lines[i].trim() && !/^(#|>|\||---)/.test(lines[i]) && !isList(lines[i])) p.push(lines[i++]);
      html += `<p>${inline(p.join(' '))}</p>`;
    }
  }
  return html;
}

function list(block) {
  const ordered = /^\d+\./.test(block[0].trim());
  let out = ordered ? '<ol>' : '<ul>';
  let item = null;
  let sub = [];
  const flush = () => {
    if (item === null) return;
    out += `<li>${inline(item)}${sub.length ? list(sub.map((s) => s.replace(/^\s{2,4}/, ''))) : ''}</li>`;
    item = null;
    sub = [];
  };
  for (const l of block) {
    if (/^\S/.test(l)) {
      flush();
      item = l.replace(/^([-*]|\d+\.)\s+/, '');
    } else if (/^\s+([-*]|\d+\.)\s+/.test(l)) {
      sub.push(l);
    } else if (sub.length) {
      sub[sub.length - 1] += ' ' + l.trim();
    } else {
      item += ' ' + l.trim();
    }
  }
  flush();
  return out + (ordered ? '</ol>' : '</ul>');
}

// Ogni capitolo "## N. Titolo" è una parte; l'introduzione resta sopra a tutte.
const LABELS = { 1: t('Clienti'), 2: t('Staff'), 3: t('Proprietari'), 4: t('Indirizzi'), 5: t('Domande') };
let parts = [];

// I link dalle pagine puntano ai capitoli italiani (#2-per-lo-staff): nelle altre lingue vale il numero del capitolo.
const chapter = (id) => /^(\d+)-/.exec(id || '')?.[1];

function show(id, scroll = false) {
  const part = parts.find((p) => p.id === id || p.anchors.includes(id))
    ?? (chapter(id) && parts.find((p) => chapter(p.id) === chapter(id))) ?? parts[0];
  if (id && id !== part.id && !part.anchors.includes(id)) id = part.id;
  for (const p of parts) p.el.classList.toggle('hidden', p !== part);
  for (const b of $('#parts').children) b.classList.toggle('active', b.dataset.id === part.id);
  history.replaceState(null, '', `#${id && part.anchors.includes(id) ? id : part.id}`);
  const target = id && id !== part.id ? document.getElementById(id) : null;
  if (target) target.scrollIntoView();
  else if (scroll) $('#parts').scrollIntoView();
}

async function load() {
  try {
    const r = await fetch(`/guida.md?lang=${lang}`);
    if (!r.ok) throw new Error();
    const doc = $('#doc');
    doc.innerHTML = render(await r.text());
    // Raggruppa in sezioni: tutto ciò che segue un h2 fino al prossimo h2.
    let cur = null;
    for (const node of [...doc.children]) {
      if (node.tagName === 'H1') { node.remove(); continue; }
      if (node.tagName === 'H2') {
        cur = { id: node.id, title: node.textContent, el: document.createElement('section'), anchors: [] };
        parts.push(cur);
      }
      if (!cur) { node.remove(); continue; }
      if (node.tagName === 'HR') { node.remove(); continue; }
      if (node.id) cur.anchors.push(node.id);
      cur.el.append(node);
    }
    // L'introduzione (con l'indice) non serve: lo fanno i pulsanti delle parti.
    doc.replaceChildren(...parts.map((p) => p.el));
    // L'indice dell'introduzione diventa la barra delle parti.
    $('#parts').replaceChildren(...parts.map((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.id = p.id;
      b.textContent = LABELS[p.title.match(/^(\d+)/)?.[1]] ?? p.title;
      b.onclick = () => show(p.id, true);
      return b;
    }));
    doc.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#"]');
      if (!a) return;
      e.preventDefault();
      show(decodeURIComponent(a.getAttribute('href').slice(1)));
    });
    show(decodeURIComponent(location.hash.slice(1)));
  } catch {
    $('#doc').replaceChildren(Object.assign(document.createElement('p'), { className: 'muted', textContent: t('Non riesco a caricare la guida. Controlla la connessione e riprova.') }));
  }
}

load();
