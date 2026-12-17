'use strict';
// Constants from the pseudocode "CONSTANTS" section (PREPARATION.md §6).
// Opening hours are stored in the DB (FR-14); these are only the defaults.

const env = process.env;

module.exports = Object.freeze({
  PORT: Number(env.PORT) || 3000,
  NODE_ENV: env.NODE_ENV || 'development',
  IS_PROD: env.NODE_ENV === 'production',
  DB_PATH: env.DB_PATH || 'data/app.db',
  SESSION_SECRET: env.SESSION_SECRET || 'dev-only-secret-change-me',

  DEFAULT_OPEN_HOUR: 6,
  DEFAULT_CLOSE_HOUR: 19,
  SLOT_MINUTES: 60,

  MAX_LOGIN_ATTEMPTS: 3,
  LOCKOUT_MINUTES: 15,

  TZ_OFFSET_MINUTES: env.TZ_OFFSET !== undefined ? Number(env.TZ_OFFSET) : 420, // WIB, UTC+7
  BOOKING_HORIZON_DAYS: 30,
  SESSION_TTL_HOURS: 8,

  HOLDER_ROLES: ['STUDENT', 'LECTURER', 'STAFF'],
  ROLES: ['STUDENT', 'LECTURER', 'STAFF', 'MANAGER', 'ADMIN'],
});
