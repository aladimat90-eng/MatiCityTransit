/*
 * One-time migration: legacy schema (users/tickets/places/vehicles/bookings)
 *  -> ERD schema (user/commuter/admin/operator/driver/route/tariff/trip/booking/...).
 *
 * Run once with:  node migrate.js
 * It makes a timestamped backup of the SQLite file before touching anything.
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DB_FILE = process.env.DB_FILE || 'mati.db';
const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
const db = new DatabaseSync(DB_FILE);

const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get();
if (!legacy) {
  console.log('No legacy "users" table found — applying ERD schema.');
  db.exec(schema);
  db.close();
  process.exit(0);
}

// 1) Flush WAL and back up the whole database before any change.
db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = `${DB_FILE}.backup-${stamp}`;
fs.copyFileSync(DB_FILE, backup);
console.log('Backup written to', backup);

// 2) Read the old rows we want to keep (accounts + saved places).
const users = db.prepare('SELECT * FROM users').all();
let places = [];
try { places = db.prepare('SELECT * FROM places').all(); } catch { /* ignore */ }
const addressOf = uid => (places.find(p => p.user_id === uid && p.slot === 1)?.addr || '');

// 3) Drop the legacy tables (foreign keys off so order does not matter).
db.exec('PRAGMA foreign_keys=OFF');
for (const t of ['tickets', 'places', 'vdocs', 'vehicles', 'declines', 'bookings', 'invites', 'users']) {
  db.exec(`DROP TABLE IF EXISTS ${t}`);
}

// 4) Build the ERD schema.
db.exec(schema);
db.exec('PRAGMA foreign_keys=ON');

const insUser = db.prepare('INSERT INTO user(user_name,user_password,user_email,account_status,created_at) VALUES(?,?,?,?,?)');
const insCommuter = db.prepare('INSERT INTO commuter(commuter_user_id,commuter_firstname,commuter_lastname,commuter_address) VALUES(?,?,?,?)');
const insAdmin = db.prepare('INSERT INTO admin(user_id,admin_name) VALUES(?,?)');
const insOperator = db.prepare('INSERT INTO operator(operator_user_id,operator_name,operator_contact,operator_address,registration_status) VALUES(?,?,?,?,?)');
const insDriver = db.prepare('INSERT INTO driver(driver_user_id,driver_operator_id,driver_status) VALUES(?,?,?)');

let migrated = 0;
for (const u of users) {
  try {
    const first = u.first || String(u.name || '').split(' ')[0] || 'User';
    const last = String(u.name || '').split(' ').slice(1).join(' ') || '';
    const name = u.name || `${first} ${last}`.trim();
    const info = insUser.run(name, u.pw, u.email, u.disabled ? 'suspended' : 'active', u.created || new Date().toISOString());
    const uid = Number(info.lastInsertRowid);

    if (u.role === 'admin') {
      insAdmin.run(uid, name);
    } else if (u.role === 'driver') {
      const op = insOperator.run(uid, name, u.phone || null, addressOf(u.id) || null, 'approved');
      insDriver.run(uid, Number(op.lastInsertRowid), 'active');
    } else {
      insCommuter.run(uid, first, last, addressOf(u.id) || null);
    }
    migrated++;
    console.log(`  migrated #${u.id} ${u.role} <${u.email}> -> user_id ${uid}`);
  } catch (e) {
    console.warn(`  skipped <${u.email}>:`, e.message);
  }
}

db.close();
console.log(`Done. ${migrated}/${users.length} account(s) migrated into the ERD schema.`);
