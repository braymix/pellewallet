import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LANGS, DEFAULT_LANG, isLang, pickLang, makeTranslator, mark, renderMarked, isMarked, dayLabel as coreDayLabel,
} from '../public/i18n-core.js';

// Traduzioni lato server: gli stessi dizionari delle pagine (public/i18n/<lingua>.json, chiave = frase italiana).
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/i18n');
const translators = {};
for (const { code } of LANGS) {
  let dict = {};
  if (code !== DEFAULT_LANG) {
    try { dict = JSON.parse(fs.readFileSync(path.join(dir, `${code}.json`), 'utf8')); } catch { /* manca: italiano */ }
  }
  translators[code] = makeTranslator(code, dict);
}

/** Traduttore di una lingua: { t, tn, locale }. Lingue sconosciute → italiano. */
export const T = (lang) => translators[isLang(lang) ? lang : DEFAULT_LANG];

/** Lingua di una richiesta: header x-lang delle pagine, ?lang=, poi Accept-Language del browser. */
export function langOf(req) {
  const h = req.get('x-lang');
  if (isLang(h)) return h;
  if (isLang(req.query?.lang)) return req.query.lang;
  return pickLang(String(req.get('accept-language') || '').split(','));
}

// Testi da salvare e tradurre dopo (notifiche, storico, movimenti). Vedi i18n-core.js.
export const M = mark;
/** Plurale dentro un testo marcato. */
export const P = (n, one, other) => ({ p: [n, one, other] });
/** Data ("AAAA-MM-GG") dentro un testo marcato: diventa "sabato 6 dicembre" nella lingua di chi legge. */
export const D = (date, f) => (f ? { d: date, f } : { d: date });
/** Testo del locale (es. il nome del servizio "Pranzo"): tradotto se è nel dizionario. */
export const C = (text) => ({ t: text });

/** Rende un testo salvato nella lingua di chi legge. Un testo non marcato si traduce se è una frase nota. */
export const render = (text, lang) => (text == null ? text : isMarked(text) ? renderMarked(text, T(lang)) : text);
export const renderKnown = (text, lang) => (text == null ? text : isMarked(text) ? renderMarked(text, T(lang)) : T(lang).t(text));
export const dayLabel = (date, lang) => coreDayLabel(date, T(lang).locale);

/**
 * Middleware: req.lang e req.tr, e i messaggi d'errore delle risposte JSON tradotti
 * (sia frasi italiane semplici sia testi marcati con M()).
 */
export function i18nMiddleware(req, res, next) {
  req.lang = langOf(req);
  req.tr = T(req.lang);
  const json = res.json.bind(res);
  res.json = (body) => {
    if (body && typeof body.error === 'string') body = { ...body, error: renderKnown(body.error, req.lang) };
    return json(body);
  };
  next();
}
