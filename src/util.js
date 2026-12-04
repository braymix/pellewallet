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
