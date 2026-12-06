// Traduzioni: parte comune a pagine e server.
//
// Le chiavi sono le frasi italiane stesse: t('Prenota un tavolo') restituisce la traduzione nella lingua
// scelta, oppure l'italiano se manca. I dizionari stanno in /i18n/<lingua>.json (chiave italiana → traduzione).
// Le variabili si scrivono tra graffe: t('Ciao {name}!', { name }). I plurali con tn(n, '1 punto', '{n} punti'):
// nel dizionario la chiave è la forma plurale italiana e il valore un oggetto con le forme di Intl.PluralRules
// (one, few, many, other).

export const LANGS = [
  { code: 'it', name: 'Italiano', flag: '🇮🇹', locale: 'it-IT' },
  { code: 'en', name: 'English', flag: '🇬🇧', locale: 'en-GB' },
  { code: 'es', name: 'Español', flag: '🇪🇸', locale: 'es-ES' },
  { code: 'fr', name: 'Français', flag: '🇫🇷', locale: 'fr-FR' },
  { code: 'de', name: 'Deutsch', flag: '🇩🇪', locale: 'de-DE' },
  { code: 'nl', name: 'Nederlands', flag: '🇳🇱', locale: 'nl-NL' },
  { code: 'ru', name: 'Русский', flag: '🇷🇺', locale: 'ru-RU' },
  { code: 'sr', name: 'Srpski', flag: '🇷🇸', locale: 'sr-Latn-RS' },
];
export const DEFAULT_LANG = 'it';
export const isLang = (c) => typeof c === 'string' && LANGS.some((l) => l.code === c);
export const localeOf = (lang) => (LANGS.find((l) => l.code === lang) ?? LANGS[0]).locale;

/** La prima lingua supportata di un elenco ("en-US", "sr-Latn"...), altrimenti l'italiano. */
export function pickLang(list) {
  for (const raw of list || []) {
    const c = String(raw || '').trim().toLowerCase().split(/[-_;]/)[0];
    if (c === 'hr' || c === 'bs' || c === 'sh' || c === 'me') return 'sr'; // lingue vicine: meglio il serbo dell'italiano
    if (isLang(c)) return c;
  }
  return DEFAULT_LANG;
}

const fill = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : m)) : s);

export function makeTranslator(lang, dict = {}) {
  const locale = localeOf(lang);
  const plural = new Intl.PluralRules(locale);
  const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const t = (key, vars) => {
    const v = dict[key];
    return fill(typeof v === 'string' && v ? v : key, vars);
  };
  const tn = (n, one, other, vars = {}) => {
    const v = dict[other];
    const all = { n: num.format(n), ...vars };
    if (v && typeof v === 'object') return fill(v[plural.select(n)] ?? v.other ?? other, all);
    return fill(n === 1 ? one : other, all);
  };
  return { lang, locale, t, tn, num: (n) => num.format(n) };
}

// ---------------------------------------------------------------- testi "marcati"
// Notifiche, storico delle prenotazioni e movimenti si salvano nel database una volta sola ma si leggono
// in tante lingue: si salva la frase italiana con le variabili, ⟦["chiave",{...}]⟧, e la si traduce quando
// la si mostra. Le variabili possono essere: {d:"AAAA-MM-GG"} una data, {p:[n,"1 persona","{n} persone"]}
// un plurale, {t:"testo"} un testo da tradurre se è nel dizionario (es. "Pranzo"), {m:"…"} un altro testo marcato.

export function mark(key, vars) {
  return `⟦${JSON.stringify(vars ? [key, vars] : [key]).replace(/⟧/g, '\\u27e7')}⟧`;
}
export const isMarked = (s) => typeof s === 'string' && s.includes('⟦');

export function renderMarked(text, tr) {
  if (!isMarked(text)) return text;
  return text.replace(/⟦(\[.*?\])⟧/g, (m, json) => {
    try {
      const [key, vars] = JSON.parse(json);
      const out = {};
      for (const [k, v] of Object.entries(vars || {})) out[k] = renderVar(v, tr);
      return tr.t(key, out);
    } catch { return m; }
  });
}

function renderVar(v, tr) {
  if (!v || typeof v !== 'object') return v;
  if (v.d) return dayLabel(v.d, tr.locale, v.f);
  if (v.p) return tr.tn(v.p[0], v.p[1], v.p[2]);
  if (v.t !== undefined) return tr.t(v.t);
  if (v.m !== undefined) return renderMarked(v.m, tr);
  return '';
}

/** "sabato 6 dicembre" nella lingua giusta. f = 'short' per "sab 6 dic". */
export function dayLabel(date, locale, f) {
  const opts = f === 'short' ? { weekday: 'short', day: 'numeric', month: 'short' } : { weekday: 'long', day: 'numeric', month: 'long' };
  return new Date(date + 'T12:00:00Z').toLocaleDateString(locale, { ...opts, timeZone: 'UTC' });
}

export const capitalize = (s) => (s ? s.charAt(0).toLocaleUpperCase() + s.slice(1) : s);

// ---------------------------------------------------------------- pagine HTML
// Le frasi scritte direttamente nell'HTML si traducono da sole: un elemento che contiene testo e solo
// elementi "in linea" (b, a, span...) è una frase intera, con gli elementi interni numerati:
// 'Ho letto l'<0>informativa privacy</0>.' Nella traduzione si spostano i numeri, non i tag.

const INLINE = new Set(['A', 'B', 'STRONG', 'EM', 'I', 'SPAN', 'SMALL', 'CODE', 'KBD', 'BR', 'ABBR', 'U', 'S', 'MARK', 'TIME', 'SUB', 'SUP', 'WBR']);
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'NOSCRIPT', 'svg', 'SVG', 'CANVAS', 'CODE', 'PRE']);
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
const hasLetters = (s) => /\p{L}/u.test(s);
export const normSpace = (s) => s.replace(/\s+/g, ' ').trim();

const isInlineTree = (el) => INLINE.has(el.tagName) && [...el.children].every(isInlineTree);

/** Testo di una frase con gli elementi interni numerati; nodes raccoglie gli elementi in ordine. */
export function sentenceKey(el, nodes = []) {
  let s = '';
  for (const n of el.childNodes) {
    if (n.nodeType === 3) s += n.nodeValue;
    else if (n.nodeType === 1) {
      const i = nodes.length;
      nodes.push(n);
      s += n.tagName === 'BR' || n.tagName === 'WBR' ? `<${i}/>` : `<${i}>${sentenceKey(n, nodes)}</${i}>`;
    }
  }
  return s;
}

/** Ricostruisce la frase tradotta con copie degli elementi originali. null se la traduzione non torna. */
function buildSentence(doc, text, nodes) {
  const frag = doc.createDocumentFragment();
  const stack = [frag];
  const re = /<(\/?)(\d+)(\/?)>/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) stack.at(-1).append(doc.createTextNode(text.slice(last, m.index)));
    last = re.lastIndex;
    const src = nodes[Number(m[2])];
    if (!src) return null;
    if (m[1]) { if (stack.length < 2) return null; stack.pop(); }
    else {
      const copy = src.cloneNode(false);
      stack.at(-1).append(copy);
      if (!m[3] && src.tagName !== 'BR' && src.tagName !== 'WBR') stack.push(copy);
    }
  }
  if (stack.length !== 1) return null;
  if (last < text.length) frag.append(doc.createTextNode(text.slice(last)));
  return frag;
}

/**
 * Traduce un pezzo di pagina. t: la funzione di traduzione (che restituisce la chiave se non la conosce).
 * Con collect al posto di t raccoglie le frasi da tradurre (per lo script che controlla i dizionari).
 */
export function translateDom(root, t, collect) {
  const doc = root.ownerDocument || root;
  const tr = (key) => {
    if (collect) { collect(key); return key; }
    return t(key);
  };
  const walk = (el) => {
    if (el.nodeType !== 1 && el.nodeType !== 11) return;
    if (el.nodeType === 1) {
      if (SKIP.has(el.tagName) || el.getAttribute('translate') === 'no' || el.getAttribute('data-biz') !== null) return;
      if (el.tagName === 'TEMPLATE') return walk(el.content);
      for (const a of ATTRS) {
        const v = el.getAttribute(a);
        if (v && hasLetters(v)) {
          const out = tr(normSpace(v));
          if (out !== normSpace(v)) el.setAttribute(a, out);
        }
      }
    }
    const kids = [...el.childNodes];
    const sentence = el.nodeType === 1 && kids.some((n) => n.nodeType === 3 && hasLetters(n.nodeValue))
      && [...el.children].every(isInlineTree);
    if (sentence) {
      for (const c of el.querySelectorAll('*')) {
        for (const a of ATTRS) {
          const v = c.getAttribute(a);
          if (v && hasLetters(v)) { const out = tr(normSpace(v)); if (out !== normSpace(v)) c.setAttribute(a, out); }
        }
      }
      const nodes = [];
      const raw = sentenceKey(el, nodes);
      const key = normSpace(raw);
      const out = tr(key);
      if (out === key) return;
      // Gli spazi prima e dopo restano: "<b>12</b><span> punti</span>" non deve diventare "12points".
      const [, lead, trail] = /^(\s*)[\s\S]*?(\s*)$/.exec(raw);
      const frag = nodes.length ? buildSentence(doc, lead + out + trail, nodes) : doc.createTextNode(lead + out + trail);
      if (frag) el.replaceChildren(frag);
      return;
    }
    for (const n of kids) {
      if (n.nodeType === 3) {
        if (!hasLetters(n.nodeValue)) continue;
        const key = normSpace(n.nodeValue);
        const out = tr(key);
        if (out !== key) n.nodeValue = n.nodeValue.replace(/^(\s*)[\s\S]*?(\s*)$/, (m, a, b) => a + out + b);
      } else walk(n);
    }
  };
  walk(root);
}
