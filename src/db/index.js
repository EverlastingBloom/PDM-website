'use strict';
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../config');

const SCHEMA = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');

function openDb(file = config.DB_PATH) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  if (file !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  return db;
}

let current = null;

/** Shared connection used by all services. Opened lazily. */
function getDb() {
  if (!current) current = openDb();
  return current;
}

/** Replace the shared connection (tests use an in-memory DB). */
function setDb(db) {
  current = db;
  return db;
}

/** Run fn inside BEGIN IMMEDIATE ... COMMIT (serialised writes, NFR-03). */
function tx(fn) {
  return getDb().transaction(fn).immediate();
}

module.exports = { openDb, getDb, setDb, tx };
