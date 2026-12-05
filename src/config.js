const env = process.env;
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

const publicUrl = (env.PUBLIC_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, '');

export const config = {
  port: num(env.PORT, 3000),
  publicUrl,
  production: env.NODE_ENV === 'production',
  businessName: env.BUSINESS_NAME || 'Al Pellegrino',
  stampsForReward: num(env.STAMPS_FOR_REWARD, 10),
  staffPin: env.STAFF_PIN || '',
  adminPin: env.ADMIN_PIN || '',
  dataDir: env.DATA_DIR || './data',
  timeZone: env.TIME_ZONE || 'Europe/Rome',
  birthdayHour: num(env.BIRTHDAY_HOUR, 9),
  welcomeRewardDays: num(env.WELCOME_REWARD_DAYS, 30),
  birthdayRewardDays: num(env.BIRTHDAY_REWARD_DAYS, 7),
  announceMinDays: num(env.ANNOUNCE_MIN_DAYS, 3),
  // Tessere senza visite da tanti mesi vengono cancellate (0 = mai). Lo dice l'informativa privacy.
  inactiveDeleteMonths: num(env.INACTIVE_DELETE_MONTHS, 24),
  vapidSubject: env.VAPID_SUBJECT || (publicUrl.startsWith('https://') ? publicUrl : 'mailto:admin@example.com'),
};

if (!config.staffPin || !config.adminPin) {
  if (config.production) {
    console.error('STAFF_PIN e ADMIN_PIN sono obbligatori in produzione.');
    process.exit(1);
  }
  config.staffPin ||= '1234';
  config.adminPin ||= '9999';
  console.warn(`[dev] PIN di default: staff=${config.staffPin} admin=${config.adminPin}`);
}
if (config.staffPin === config.adminPin) {
  console.error('STAFF_PIN e ADMIN_PIN devono essere diversi.');
  process.exit(1);
}
