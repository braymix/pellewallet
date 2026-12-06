// Lingua della pagina: scelta dall'utente (salvata sul telefono), altrimenti quella del browser, altrimenti l'italiano.
// Si importa prima di tutto il resto (lo fa common.js): quando la pagina parte il testo è già tradotto.
import {
  LANGS, DEFAULT_LANG, isLang, pickLang, makeTranslator, translateDom, normSpace, renderMarked, isMarked, dayLabel as coreDayLabel, capitalize,
} from '/i18n-core.js';

function detect() {
  try {
    const q = new URLSearchParams(location.search).get('lang');
    if (isLang(q)) { localStorage.setItem('pw_lang', q); return q; }
  } catch { /* niente localStorage */ }
  try {
    const saved = localStorage.getItem('pw_lang');
    if (isLang(saved)) return saved;
  } catch { /* niente localStorage */ }
  return pickLang(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

export const lang = detect();
let dict = {};
if (lang !== DEFAULT_LANG) {
  try {
    const r = await fetch(`/i18n/${lang}.json`);
    if (r.ok) dict = await r.json();
  } catch { /* offline senza copia: resta l'italiano */ }
}

const tr = makeTranslator(lang, dict);
export const { t, tn, locale } = tr;
/** Testo salvato dal server con le variabili (notifiche, storico): tradotto qui. */
export const tm = (text) => (isMarked(text) ? renderMarked(text, tr) : t(text ?? ''));
/** "sabato 6 dicembre" (f = 'short': "sab 6 dic"). */
export const dayLabel = (date, f) => coreDayLabel(date, locale, f);
export { capitalize, LANGS };

/** Cambia lingua e ricarica la pagina. */
export function setLang(code) {
  if (!isLang(code)) return;
  try { localStorage.setItem('pw_lang', code); } catch { /* pazienza */ }
  const url = new URL(location.href);
  url.searchParams.delete('lang');
  location.replace(url.href);
}

/** Menu a tendina delle lingue. */
export function langSelect() {
  const sel = document.createElement('select');
  sel.className = 'lang-select';
  sel.setAttribute('aria-label', t('Lingua'));
  for (const l of LANGS) sel.add(new Option(`${l.flag} ${l.name}`, l.code, false, l.code === lang));
  sel.addEventListener('change', () => setLang(sel.value));
  return sel;
}

/** Traduce l'HTML di una pagina o di un pezzo appena creato. */
export const translate = (root) => translateDom(root, t);

document.documentElement.lang = lang;
document.title = t(normSpace(document.title));
translate(document.body);
document.querySelectorAll('[data-lang]').forEach((el) => el.replaceChildren(langSelect()));
