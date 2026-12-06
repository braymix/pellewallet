import { db, tx, getSetting, setSetting } from './db.js';
import { config } from './config.js';
import { firstName } from './util.js';
import { notify } from './inbox.js';
import { M, P } from './i18n.js';

// Regole dei punti: modificabili dal pannello dei proprietari, salvate in settings.
const RULES = {
  pointsPerEuro: { key: 'points_per_euro', def: 1, min: 0.1, max: 20 },
  confirmAboveEur: { key: 'confirm_above_eur', def: 50, min: 1, max: 5000 },
  maxPurchaseEur: { key: 'max_purchase_eur', def: 300, min: 1, max: 10000 },
  pointsExpiryMonths: { key: 'points_expiry_months', def: 12, min: 0, max: 60 }, // 0 = non scadono
};

export function loyaltySettings() {
  const out = {};
  for (const [name, r] of Object.entries(RULES)) {
    const v = getSetting(r.key);
    out[name] = v === null ? r.def : Number(v);
  }
  return out;
}

/** Salva le regole valide; restituisce un messaggio d'errore o null. */
export function saveLoyaltySettings(input) {
  for (const [name, r] of Object.entries(RULES)) {
    if (input[name] === undefined) continue;
    const v = Number(input[name]);
    if (!Number.isFinite(v) || v < r.min || v > r.max) return M('Valore non valido per {name} (tra {min} e {max})', { name, min: r.min, max: r.max });
  }
  const merged = { ...loyaltySettings(), ...input };
  if (Number(merged.confirmAboveEur) > Number(merged.maxPurchaseEur)) return 'La soglia di conferma non può superare il massimo';
  for (const [name, r] of Object.entries(RULES)) if (input[name] !== undefined) setSetting(r.key, Number(input[name]));
  return null;
}

export const pointsFor = (cents, perEuro) => Math.floor((cents * perEuro) / 100 + 1e-9);

export const activeCatalog = () =>
  db.prepare('SELECT id, emoji, title, points FROM catalog WHERE active = 1 ORDER BY points, id').all();

const DEFAULT_CATALOG = [
  ['☕', 'Caffè', 30],
  ['🥐', 'Cappuccino e brioche', 60],
  ['🍹', 'Aperitivo', 90],
  ['🍰', 'Dolce al ristorante', 200],
  ['💶', '10 € di sconto al ristorante', 400],
];

/**
 * Passaggio dai timbri ai punti, una volta sola: crea il catalogo di partenza e converte
 * i timbri in punti con lo stesso valore (10 timbri = un caffè = punti del caffè).
 * Gli omaggi "tessera completa" non ancora usati restano validi.
 */
export function migrateToPoints() {
  if (getSetting('points_migrated')) return;
  tx(() => {
    if (!db.prepare('SELECT 1 FROM catalog LIMIT 1').get()) {
      const ins = db.prepare('INSERT INTO catalog (emoji, title, points) VALUES (?, ?, ?)');
      for (const row of DEFAULT_CATALOG) ins.run(...row);
    }
    const perStamp = Math.max(1, Math.round(DEFAULT_CATALOG[0][2] / (config.stampsForReward || 10)));
    const people = db.prepare('SELECT id, stamps FROM customers WHERE stamps > 0').all();
    for (const p of people) {
      const pts = p.stamps * perStamp;
      db.prepare(`INSERT INTO ledger (customer_id, kind, points, label) VALUES (?, 'convert', ?, ?)`)
        .run(p.id, pts, M('{stamps} convertiti', { stamps: P(p.stamps, '1 timbro', '{n} timbri') }));
      db.prepare('UPDATE customers SET points = points + ?, stamps = 0 WHERE id = ?').run(pts, p.id);
    }
    db.exec(`UPDATE customers SET last_activity_at = COALESCE(last_activity_at, last_stamp_at, created_at)`);
    setSetting('points_migrated', new Date().toISOString());
    if (people.length) console.log(`Timbri convertiti in punti per ${people.length} clienti (${perStamp} punti a timbro).`);
  });
}

/**
 * Cancella le tessere senza visite (spese, premi o omaggi usati) da inactiveDeleteMonths mesi,
 * come promette l'informativa privacy. Punti, movimenti e notifiche se ne vanno con la tessera.
 */
export function runInactiveCleanup() {
  const months = config.inactiveDeleteMonths;
  if (!months) return 0;
  const r = db.prepare(`DELETE FROM customers WHERE COALESCE(last_activity_at, created_at) < datetime('now', ?)`).run(`-${months} months`);
  if (r.changes) console.log(`Privacy: cancellate ${r.changes} tessere inattive da più di ${months} mesi.`);
  return r.changes;
}

/**
 * Punti che scadono dopo N mesi senza visite. Due settimane prima arriva un solo avviso.
 */
export async function runPointsExpiry() {
  const { pointsExpiryMonths: months } = loyaltySettings();
  if (!months) return { warned: 0, expired: 0 };
  const limit = `-${months} months`;

  const toWarn = db.prepare(`
    SELECT id, name, points FROM customers
    WHERE points > 0
      AND last_activity_at < datetime('now', ?, '+14 days')
      AND last_activity_at >= datetime('now', ?)
      AND (points_warned_at IS NULL OR points_warned_at < last_activity_at)`).all(limit, limit);
  for (const c of toWarn) {
    db.prepare(`UPDATE customers SET points_warned_at = datetime('now') WHERE id = ?`).run(c.id);
    await notify(c.id, {
      kind: 'expiry',
      title: M('{name}, i tuoi {points} stanno per scadere', { name: firstName(c.name), points: P(c.points, '1 punto', '{n} punti') }),
      body: M('Passa a trovarci entro due settimane: basta una consumazione e restano tuoi. ☕'),
    });
  }

  const expired = db.prepare(`SELECT id, points FROM customers WHERE points > 0 AND COALESCE(last_activity_at, created_at) < datetime('now', ?)`).all(limit);
  for (const c of expired) {
    tx(() => {
      db.prepare(`INSERT INTO ledger (customer_id, kind, points, label) VALUES (?, 'expire', ?, ?)`)
        .run(c.id, -c.points, M('Scaduti dopo {months} senza visite', { months: P(months, '1 mese', '{n} mesi') }));
      db.prepare('UPDATE customers SET points = 0 WHERE id = ?').run(c.id);
    });
    // Solo nella tessera, senza notifica push: niente messaggi tristi sul telefono.
    await notify(c.id, {
      kind: 'expired', push: false,
      title: M('{points} scaduti', { points: P(c.points, '1 punto', '{n} punti') }),
      body: M("Erano passati {months} dall'ultima visita. Ti aspettiamo per ricominciare! ☕", { months: P(months, '1 mese', '{n} mesi') }),
    });
  }
  if (toWarn.length || expired.length) console.log(`Punti: ${toWarn.length} avvisi, ${expired.length} tessere scadute.`);
  return { warned: toWarn.length, expired: expired.length };
}
