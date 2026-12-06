import { db, tx, addReward, logEvent } from './db.js';
import { config } from './config.js';
import { nowInTz, firstName } from './util.js';
import { notify } from './inbox.js';
import { M, P } from './i18n.js';
import { runPointsExpiry, runInactiveCleanup } from './points.js';
import { runBookingCleanup, runBookingReminders } from './bookings.js';
import { pruneOrphanMedia } from './menus.js';

/**
 * Regala il caffè di compleanno a chi compie gli anni oggi (fuso del locale),
 * una volta all'anno, a partire da BIRTHDAY_HOUR. Chi è nato il 29 febbraio
 * negli anni non bisestili festeggia il 28.
 */
export async function runBirthdayCheck() {
  const { year, month, day, hour } = nowInTz(config.timeZone);
  if (hour < config.birthdayHour) return 0;

  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const feb29 = !leap && month === 2 && day === 28 ? ' OR (birth_month = 2 AND birth_day = 29)' : '';

  const people = db.prepare(`
    SELECT id, name FROM customers
    WHERE ((birth_month = ? AND birth_day = ?)${feb29})
      AND (last_birthday_year IS NULL OR last_birthday_year < ?)`).all(month, day, year);

  for (const p of people) {
    tx(() => {
      addReward(p.id, 'birthday', config.birthdayRewardDays);
      db.prepare('UPDATE customers SET last_birthday_year = ? WHERE id = ?').run(year, p.id);
      logEvent(p.id, 'birthday');
    });
    await notify(p.id, {
      kind: 'birthday',
      title: M('Buon compleanno, {name}! 🎂', { name: firstName(p.name) }),
      body: M('Oggi il caffè te lo offriamo noi: lo trovi tra i tuoi omaggi, vale {days}. Ti aspettiamo!', { days: P(config.birthdayRewardDays, '1 giorno', '{n} giorni') }),
    });
  }
  if (people.length) console.log(`Compleanni: ${people.length} caffè regalati.`);
  return people.length;
}

export function startScheduler() {
  const tick = () => {
    runBirthdayCheck().catch((e) => console.error('Errore controllo compleanni', e));
    runPointsExpiry().catch((e) => console.error('Errore scadenza punti', e));
    try { runInactiveCleanup(); } catch (e) { console.error('Errore pulizia tessere inattive', e); }
    try { runBookingCleanup(); } catch (e) { console.error('Errore pulizia prenotazioni', e); }
    runBookingReminders().catch((e) => console.error('Errore promemoria prenotazioni', e));
    try { pruneOrphanMedia(); } catch (e) { console.error('Errore pulizia foto', e); }
  };
  setTimeout(tick, 5_000);
  setInterval(tick, 10 * 60_000);
}
