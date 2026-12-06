// Controllo delle traduzioni: raccoglie tutte le frasi italiane del codice e delle pagine
// e dice cosa manca (o non serve più) nei dizionari public/i18n/<lingua>.json.
//
//   node scripts/i18n.mjs            elenco delle frasi mancanti per lingua
//   node scripts/i18n.mjs --keys     tutte le frasi da tradurre (JSON), con le forme dei plurali
//   node scripts/i18n.mjs --prune    toglie dai dizionari le frasi che il codice non usa più
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGS, translateDom, normSpace } from '../public/i18n-core.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const keys = new Map(); // chiave -> { one?: forma singolare italiana, where: Set }
const add = (key, where, one) => {
  if (!key || !/\p{L}/u.test(key.replace(/\{\w+\}/g, ''))) return;
  const k = keys.get(key) ?? { where: new Set() };
  if (one) k.one = one;
  k.where.add(where);
  keys.set(key, k);
};

// Testi che non stanno nel codice ma nei dati di partenza del database (servizi, premi, sezioni del menù...):
// se i proprietari non li cambiano, i clienti li leggono tradotti.
const EXTRA = [
  'Pranzo', 'Cena', 'Colazione', 'Aperitivo', 'Caffè', 'Cappuccino e brioche', 'Dolce al ristorante', '10 € di sconto al ristorante',
  'Antipasti', 'Primi', 'Secondi', 'Contorni', 'Dolci', 'Bevande', 'Vini', 'Pizze', 'Bancone', 'Proprietari', 'Cliente',
  'Correzione', 'Regalo dei proprietari', 'Lingua',
];
EXTRA.forEach((k) => add(k, 'dati'));

// ---------------------------------------------------------------- codice JavaScript

const STR = String.raw`(['"\x60])((?:\\.|(?!\1)[^\\])*)\1`;
const unescape = (s) => s.replace(/\\n/g, '\n').replace(/\\u([0-9a-f]{4})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1');
const ARG = String.raw`(?:[^'"\x60()]|\([^()]*(?:\([^()]*\)[^()]*)*\))*?`; // primo argomento: numero o espressione

function scanJs(file, server) {
  const src = read(file);
  const where = file;
  for (const m of src.matchAll(new RegExp(String.raw`(?<![\w$.])(?:t|tr|M)\(\s*${STR}`, 'g'))) {
    if (m[1] === '`' && m[2].includes('${')) continue;
    add(unescape(m[2]), where);
  }
  for (const m of src.matchAll(new RegExp(String.raw`(?<![\w$.])(?:tn|P)\(${ARG},\s*${STR}\s*,\s*${STR.replace('\\1', '\\3')}`, 'g'))) {
    add(unescape(m[4]), where, unescape(m[2]));
  }
  if (server) {
    // Messaggi d'errore scritti come frasi semplici: li traduce il middleware.
    for (const m of src.matchAll(new RegExp(String.raw`(?:error:|return)\s+${STR}`, 'g'))) {
      if (m[2].includes(' ') && !m[2].includes('${')) add(unescape(m[2]), where);
    }
    for (const m of src.matchAll(/REWARD_LABELS = \{([\s\S]*?)\}/g)) for (const s of m[1].matchAll(/'([^']+)'/g)) add(s[1], where);
  }
}

for (const f of fs.readdirSync(path.join(root, 'public'))) {
  if (f.endsWith('.js') && !f.startsWith('i18n')) scanJs(`public/${f}`, false);
}
scanJs('public/i18n.js', false);
scanJs('server.js', true);
for (const f of fs.readdirSync(path.join(root, 'src'))) if (f.endsWith('.js')) scanJs(`src/${f}`, true);
add('Caffè omaggio', 'server.js');

// ---------------------------------------------------------------- pagine HTML (un piccolo parser basta: le pagine sono semplici)

const VOID = new Set(['AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT', 'LINK', 'META', 'SOURCE', 'TRACK', 'WBR']);
const RAW = new Set(['SCRIPT', 'STYLE', 'TEXTAREA']);
const decode = (s) => s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

class Node {
  constructor(type, tagName = null, value = '') { Object.assign(this, { nodeType: type, tagName, nodeValue: value, childNodes: [], attrs: {} }); }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  getAttribute(a) { return this.attrs[a] ?? null; }
  setAttribute() {}
  querySelectorAll() { const out = []; const walk = (n) => n.children.forEach((c) => { out.push(c); walk(c); }); walk(this); return out; }
  get content() { const f = new Node(11); f.childNodes = this.childNodes; return f; }
}

function parse(html) {
  const doc = new Node(9);
  const stack = [doc];
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z0-9]+)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+|<)/gi;
  let m;
  while ((m = re.exec(html))) {
    const top = stack.at(-1);
    if (m[1]) {
      const tag = m[1].toUpperCase();
      const i = stack.findLastIndex((n) => n.tagName === tag);
      if (i > 0) stack.length = i;
    } else if (m[2]) {
      const el = new Node(1, m[2].toUpperCase());
      for (const a of (m[3] || '').matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
        el.attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? a[4] ?? '');
      }
      top.childNodes.push(el);
      if (RAW.has(el.tagName)) {
        const end = html.toLowerCase().indexOf(`</${m[2].toLowerCase()}`, re.lastIndex);
        el.childNodes.push(new Node(3, null, html.slice(re.lastIndex, end)));
        re.lastIndex = end;
      } else if (!VOID.has(el.tagName) && !m[4]) stack.push(el);
    } else if (m[5] !== undefined) {
      top.childNodes.push(new Node(3, null, decode(m[5])));
    }
  }
  return doc;
}

for (const f of fs.readdirSync(path.join(root, 'public'))) {
  if (!f.endsWith('.html')) continue;
  const html = read(`public/${f}`);
  const title = /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  if (title) add(normSpace(decode(title)), `public/${f}`);
  const body = parse(html).querySelectorAll().find((n) => n.tagName === 'BODY');
  translateDom(body, null, (k) => add(k, `public/${f}`));
}

// ---------------------------------------------------------------- confronto con i dizionari

const args = process.argv.slice(2);
if (args.includes('--keys')) {
  const out = {};
  for (const [k, v] of keys) out[k] = v.one ? { one: v.one } : '';
  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
}

let missingTotal = 0;
for (const { code } of LANGS) {
  if (code === 'it') continue;
  const file = path.join(root, 'public/i18n', `${code}.json`);
  const dict = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const missing = [...keys.keys()].filter((k) => !dict[k] || (keys.get(k).one && typeof dict[k] !== 'object'));
  const unused = Object.keys(dict).filter((k) => !keys.has(k));
  // Le variabili {x} della traduzione devono essere quelle dell'italiano.
  const vars = (s, skipN) => [...new Set([...String(s).matchAll(/\{(\w+)\}/g)].map((x) => x[1]))].filter((x) => !(skipN && x === 'n')).sort().join(',');
  const tags = (s) => [...String(s).matchAll(/<\/?(\d+)\/?>/g)].map((x) => x[0]).sort().join(',');
  const broken = Object.entries(dict).filter(([k, v]) => keys.has(k)).filter(([k, v]) => {
    const forms = typeof v === 'object' ? Object.values(v) : [v];
    const plural = !!keys.get(k).one;
    return forms.some((f) => vars(f, plural) !== vars(k, plural) || tags(f) !== tags(k));
  });
  missingTotal += missing.length;
  console.log(`${code}: ${missing.length} mancanti, ${unused.length} non usate, ${broken.length} con variabili o tag diversi`);
  for (const k of missing) console.log(`  - ${JSON.stringify(k)}`);
  for (const [k] of broken) console.log(`  ! ${JSON.stringify(k)}`);
  if (args.includes('--prune') && unused.length) {
    for (const k of unused) delete dict[k];
    fs.writeFileSync(file, JSON.stringify(dict, null, 1) + '\n');
  } else for (const k of unused) console.log(`  ~ ${JSON.stringify(k)}`);
}
process.exitCode = missingTotal ? 1 : 0;
