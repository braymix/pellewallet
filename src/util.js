import crypto from 'node:crypto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // niente 0/O/1/I

export function generateCode(len = 8) {
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return s;
}

export const generateToken = () => crypto.randomBytes(24).toString('base64url');

/** Normalizza ciò che legge lo scanner o che lo staff digita: "PW:abcd-1234" -> "ABCD1234". */
export function normalizeCode(raw) {
  return String(raw || '').toUpperCase().replace(/^PW:/, '').replace(/[^A-Z0-9]/g, '');
}

export function nowInTz(timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  return { year: +parts.year, month: +parts.month, day: +parts.day, hour: +parts.hour };
}

/** Data ("YYYY-MM-DD") e minuti dalla mezzanotte, nel fuso del locale. */
export function localNow(timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute };
}

// Frasi italiane: si traducono quando si mandano al telefono (vedi formatReward in server.js).
export const REWARD_LABELS = {
  welcome: 'Caffè di benvenuto',
  stamps: 'Caffè omaggio — tessera completa',
  birthday: 'Caffè di compleanno',
};

export const firstName = (name) => String(name).trim().split(/\s+/)[0];

export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Password dei clienti (facoltative): scrypt con sale casuale, formato "scrypt$sale$hash".
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 32);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export function verifyPassword(password, stored) {
  const [algo, salt, hash] = String(stored || '').split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = crypto.scryptSync(String(password), Buffer.from(salt, 'base64url'), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}
