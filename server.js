const fs = require('fs');
const path = require('path');
const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const { PORT = 3000, JWT_SECRET, ADMIN_INVITE_CODE, DB_FILE = 'mati.db', HOST = '127.0.0.1', STAFF_ACCESS_KEY = '', STAFF_ALLOWED_IPS = '' } = process.env;
if (!JWT_SECRET || !ADMIN_INVITE_CODE) { console.error('Missing JWT_SECRET or ADMIN_INVITE_CODE. Copy .env.example to .env and fill it in.'); process.exit(1); }

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;');
db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));

const app = express();
app.use('/api/vehicles', express.json({ limit: '12mb' }));
app.use(express.json({ limit: '200kb' }));

/* ============================ helpers ============================ */
const clean = (s, n = 120) => String(s ?? '').trim().slice(0, n);
const hits = new Map(), fails = new Map();
const limit = (q, r, next) => { const now = Date.now(), h = (hits.get(q.ip) || []).filter(t => now - t < 9e5); if (h.length >= 60) return r.status(429).json({ error: 'Too many attempts. Try again later.' }); h.push(now); hits.set(q.ip, h); next(); };
const wrap = f => (q, r) => { try { f(q, r); } catch (e) { console.error(e); r.status(500).json({ error: 'Server error' }); } };

// A user's role is derived from which subtype row exists (the ERD user table has no role column).
const roleOf = id => {
  const x = db.prepare(`SELECT
      (SELECT 1 FROM admin    WHERE user_id=?)         AS a,
      (SELECT 1 FROM driver   WHERE driver_user_id=?)  AS d,
      (SELECT 1 FROM operator WHERE operator_user_id=?) AS o,
      (SELECT 1 FROM commuter WHERE commuter_user_id=?) AS c`).get(id, id, id, id);
  return x.a ? 'admin' : x.d ? 'driver' : x.o ? 'operator' : x.c ? 'commuter' : null;
};
const operatorOf = uid => db.prepare('SELECT * FROM operator WHERE operator_user_id=?').get(uid);
const driverOf = uid => db.prepare('SELECT * FROM driver WHERE driver_user_id=?').get(uid);
const commuterOf = uid => db.prepare('SELECT * FROM commuter WHERE commuter_user_id=?').get(uid);

const pub = u => {
  const role = roleOf(u.user_id);
  const out = { id: u.user_id, role, name: u.user_name, email: u.user_email, status: u.account_status, created: u.created_at };
  if (role === 'commuter') { const c = commuterOf(u.user_id); Object.assign(out, { commuter_id: c.commuter_id, first: c.commuter_firstname, last: c.commuter_lastname, address: c.commuter_address }); }
  if (role === 'admin') { out.admin_name = db.prepare('SELECT admin_name FROM admin WHERE user_id=?').get(u.user_id).admin_name; }
  if (role === 'driver') { const d = driverOf(u.user_id), o = operatorOf(u.user_id) || {}; Object.assign(out, { driver_id: d.driver_id, operator_id: d.driver_operator_id, licence: d.driver_licence_number, licence_expiry: d.driver_licence_expiration, phone: o.operator_contact, address: o.operator_address, operator_name: o.operator_name, is_driver: true }); }
  if (role === 'operator') { const o = operatorOf(u.user_id); Object.assign(out, { operator_id: o.operator_id, phone: o.operator_contact, address: o.operator_address, operator_name: o.operator_name, assoc_id: o.operator_assoc_id, operator_status: o.registration_status }); }
  return out;
};

const auth = roles => (q, r, next) => {
  try {
    const { id } = jwt.verify((q.headers.authorization || '').slice(7), JWT_SECRET);
    const u = db.prepare('SELECT * FROM user WHERE user_id=?').get(id);
    if (!u || u.account_status !== 'active') throw 0;
    const role = roleOf(u.user_id);
    if (roles && !roles.includes(role)) throw 0;
    q.user = u; q.role = role; next();
  } catch { r.status(401).json({ error: 'Not authorized' }); }
};

/* ---- staff protection: optional network allow-list + secret staff key ---- */
const ips = STAFF_ALLOWED_IPS.split(',').map(x => x.trim()).filter(Boolean), ipOf = q => (q.ip || '').replace('::ffff:', '');
const ipOk = q => !ips.length || ['127.0.0.1', '::1'].includes(ipOf(q)) || ips.includes(ipOf(q));
const staffGate = (q, r, next) => {
  if (!ipOk(q)) return r.status(403).json({ error: 'Not allowed from this network.' });
  if (STAFF_ACCESS_KEY) {
    const k = ipOf(q) + '|key', f = fails.get(k) || { n: 0, t: 0 }, recent = Date.now() - f.t < 9e5;
    if (f.n >= 5 && recent) return r.status(429).json({ error: 'Too many wrong keys. Try again in 15 minutes.' });
    const a = Buffer.from(String(q.headers['x-staff-key'] || '')), b = Buffer.from(STAFF_ACCESS_KEY);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) { fails.set(k, { n: (recent ? f.n : 0) + 1, t: Date.now() }); return r.status(403).json({ error: 'Invalid staff access key.' }); }
    fails.delete(k);
  }
  next();
};
const adminOnly = (q, r, next) => (q.body && q.body.role === 'admin') ? staffGate(q, r, next) : next();

const notify = (userId, title, message) => db.prepare('INSERT INTO notification(notif_user_id,notification_title,notification_message) VALUES(?,?,?)').run(userId, clean(title, 120), clean(message, 500));
const tariffFor = (routeId, vtype) => db.prepare(`SELECT * FROM tariff WHERE tariff_route_id=? AND vehicle_type=? AND tariff_status='active'
  AND effective_date<=date('now') AND (expiration_date IS NULL OR expiration_date>=date('now'))
  ORDER BY effective_date DESC, tariff_id DESC LIMIT 1`).get(routeId, vtype);
const docKeys = id => db.prepare('SELECT key FROM vdocs WHERE vehicle_id=?').all(id).map(x => x.key);

/* ============================ auth ============================ */
app.get('/api/config', (q, r) => r.json({ center: { lat: 6.9553, lng: 126.2167 }, staffKey: !!STAFF_ACCESS_KEY }));
app.post('/api/staff/check', limit, staffGate, (q, r) => r.json({ ok: true }));

app.post('/api/register', limit, adminOnly, wrap((q, r) => {
  const b = q.body || {};
  let role = String(b.role || '').toLowerCase();
  if (role === 'client') role = 'commuter';
  if (!['commuter', 'driver', 'operator', 'admin'].includes(role)) role = 'commuter';
  const isAdmin = role === 'admin', needsBusiness = role === 'driver' || role === 'operator' || isAdmin;

  const email = clean(b.email, 120).toLowerCase();
  const pw = String(b.password || '');
  const first = clean(b.first, 50), middle = clean(b.middle, 50), last = clean(b.last, 50);
  const name = needsBusiness ? clean(b.name || [first, middle, last].filter(Boolean).join(' '), 120) : [first, middle, last].filter(Boolean).join(' ');
  const phone = clean(b.phone, 40).replace(/\s/g, '');
  const address = clean(b.address, 160);

  const noAdmin = !db.prepare('SELECT 1 FROM admin').get();
  const inv = (isAdmin && !noAdmin) ? db.prepare('SELECT * FROM invites WHERE code=? AND used=0 AND expires>? AND email=?').get(clean(b.inviteCode, 40), Date.now(), email) : null;

  const bad = (!name || (!needsBusiness && !first))
    ? 'Please fill in all required fields.'
    : !/^\S+@\S+\.\S+$/.test(email) ? 'Enter a valid email address.'
      : pw.length < 6 ? 'Password must be at least 6 characters.'
        : (isAdmin && !(noAdmin ? b.inviteCode === ADMIN_INVITE_CODE : inv)) ? 'Invalid or expired invitation code.'
          : '';
  if (bad) return r.status(400).json({ error: bad });

  db.exec('BEGIN');
  try {
    const uid = Number(db.prepare('INSERT INTO user(user_name,user_password,user_email) VALUES(?,?,?)').run(name, bcrypt.hashSync(pw, 10), email).lastInsertRowid);
    if (role === 'commuter') {
      db.prepare('INSERT INTO commuter(commuter_user_id,commuter_firstname,commuter_lastname,commuter_address) VALUES(?,?,?,?)').run(uid, first || name, last, address || null);
    } else if (isAdmin) {
      db.prepare('INSERT INTO admin(user_id,admin_name) VALUES(?,?)').run(uid, name);
    } else if (role === 'operator') {
      db.prepare('INSERT INTO operator(operator_user_id,operator_assoc_id,operator_name,operator_contact,operator_address,registration_status) VALUES(?,?,?,?,?,?)').run(uid, b.assoc_id ? +b.assoc_id : null, name, phone || null, address || null, 'pending');
    } else { // driver: auto-create their own operator so they can register vehicles
      const oid = Number(db.prepare('INSERT INTO operator(operator_user_id,operator_name,operator_contact,operator_address,registration_status) VALUES(?,?,?,?,?)').run(uid, name, phone || null, address || null, 'approved').lastInsertRowid);
      db.prepare('INSERT INTO driver(driver_user_id,driver_operator_id,driver_licence_number,driver_licence_expiration,driver_status) VALUES(?,?,?,?,?)').run(uid, oid, clean(b.licence, 40) || null, clean(b.licenceExpiry, 20) || null, 'active');
    }
    if (inv) db.prepare('UPDATE invites SET used=1 WHERE code=?').run(inv.code);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    return r.status(409).json({ error: 'Account already exists.' });
  }
  r.json({ ok: true });
}));

app.post('/api/login', limit, adminOnly, wrap((q, r) => {
  let role = String(q.body.role || '').toLowerCase();
  if (role === 'client') role = 'commuter';
  const id = clean(q.body.id, 120).toLowerCase();
  const u = db.prepare('SELECT * FROM user WHERE user_email=?').get(id);

  const k = role + id, fl = fails.get(k) || { n: 0, t: 0 }, recent = Date.now() - fl.t < 9e5;
  if (fl.n >= 5 && recent) return r.status(429).json({ error: 'Too many failed attempts. Try again in 15 minutes.' });
  if (!u || !bcrypt.compareSync(String(q.body.password || ''), u.user_password)) { fails.set(k, { n: (recent ? fl.n : 0) + 1, t: Date.now() }); return r.status(401).json({ error: 'Incorrect email or password.' }); }
  if (u.account_status !== 'active') return r.status(403).json({ error: 'This account is suspended.' });
  if (role && roleOf(u.user_id) !== role) return r.status(401).json({ error: 'This account is not registered as ' + role + '.' });

  fails.delete(k);
  r.json({ token: jwt.sign({ id: u.user_id }, JWT_SECRET, { expiresIn: role === 'admin' ? '8h' : '7d' }), user: pub(u) });
}));
app.get('/api/me', auth(), (q, r) => r.json({ user: pub(q.user) }));

/* ============================ notifications ============================ */
app.get('/api/notifications', auth(), wrap((q, r) => r.json(db.prepare('SELECT * FROM notification WHERE notif_user_id=? ORDER BY date_sent DESC, notification_id DESC LIMIT 50').all(q.user.user_id))));
app.patch('/api/notifications/:id/read', auth(), wrap((q, r) => { db.prepare('UPDATE notification SET is_read=1 WHERE notification_id=? AND notif_user_id=?').run(+q.params.id, q.user.user_id); r.json({ ok: true }); }));
app.post('/api/notifications/read-all', auth(), wrap((q, r) => { db.prepare('UPDATE notification SET is_read=1 WHERE notif_user_id=?').run(q.user.user_id); r.json({ ok: true }); }));

/* ============================ commuter: routes, trips, bookings ============================ */
const ROUTE_WITH_AREA = `SELECT r.*,a.lat AS area_lat,a.lng AS area_lng,a.radius_m AS area_radius_m FROM route r LEFT JOIN route_area a ON a.route_id=r.route_id`;
app.get('/api/routes', auth(), wrap((q, r) => r.json(db.prepare(ROUTE_WITH_AREA + " WHERE r.route_status='active' ORDER BY r.route_name").all())));

/* Current posted fares, for the commuter "fare finder". */
app.get('/api/tariffs', auth(), wrap((q, r) => r.json(db.prepare(`SELECT tf.tariff_id,tf.tariff_route_id,tf.vehicle_type,tf.regular_fare,tf.discounted_fare,
    r.route_name,r.route_origin,r.route_destination
  FROM tariff tf JOIN route r ON r.route_id=tf.tariff_route_id
  WHERE tf.tariff_status='active' AND r.route_status='active' AND tf.effective_date<=date('now')
    AND (tf.expiration_date IS NULL OR tf.expiration_date>=date('now'))
  ORDER BY r.route_origin,r.route_destination,tf.vehicle_type`).all())));

/* Public rider info shown to commuters (no licence number or other private data). */
const RIDER_INFO = `v.passenger_capacity,v.vehicle_registration_number,
  o.operator_name,ta.assoc_name,d.driver_status,u.created_at AS driver_since,
  CASE WHEN d.driver_licence_expiration IS NULL OR d.driver_licence_expiration='' THEN NULL
       WHEN d.driver_licence_expiration>=date('now') THEN 1 ELSE 0 END AS licence_valid,
  (SELECT COUNT(*) FROM trip x WHERE x.trip_driver_id=d.driver_id AND x.trip_status='completed') AS trips_done`;

app.get('/api/trips', auth(), wrap((q, r) => {
  const routeId = q.query.route_id ? +q.query.route_id : null;
  const rows = db.prepare(`SELECT t.trip_id,t.trip_route_id,t.trip_vehicle_id,t.departure_time,t.arrival_time,t.available_seats,t.trip_status,
      r.route_name,r.route_origin,r.route_destination,
      v.vehicle_type,v.plate_number,v.passenger_capacity,
      d.driver_id,u.user_name AS driver_name,o.operator_contact AS driver_phone,
      ${RIDER_INFO},
      tf.tariff_id,tf.regular_fare,tf.discounted_fare
    FROM trip t
    JOIN route r ON r.route_id=t.trip_route_id
    JOIN vehicle v ON v.vehicle_id=t.trip_vehicle_id
    JOIN driver d ON d.driver_id=t.trip_driver_id
    JOIN user u ON u.user_id=d.driver_user_id
    LEFT JOIN operator o ON o.operator_id=d.driver_operator_id
    LEFT JOIN transportassoc ta ON ta.assoc_id=o.operator_assoc_id
    LEFT JOIN tariff tf ON tf.tariff_id=(
      SELECT tariff_id FROM tariff WHERE tariff_route_id=t.trip_route_id AND vehicle_type=v.vehicle_type
        AND tariff_status='active' AND effective_date<=date('now') AND (expiration_date IS NULL OR expiration_date>=date('now'))
      ORDER BY effective_date DESC, tariff_id DESC LIMIT 1)
    WHERE t.trip_status IN ('scheduled','ongoing') AND t.available_seats>0 AND r.route_status='active'
      ${routeId ? 'AND t.trip_route_id=' + routeId : ''}
    ORDER BY t.departure_time LIMIT 100`).all();
  r.json(rows);
}));

const BOOKING_SELECT = `SELECT b.booking_id,b.booking_trip_id,b.booking_tariff_id,b.booking_date,b.number_of_passengers,b.fare_per_passenger,b.total_fare,b.booking_status,
  t.departure_time,t.arrival_time,t.trip_status,
  r.route_id,r.route_name,r.route_origin,r.route_destination,
  v.vehicle_type,v.plate_number,
  d.driver_id,u.user_name AS driver_name,o.operator_contact AS driver_phone,
  ${RIDER_INFO}
  FROM booking b
  JOIN trip t ON t.trip_id=b.booking_trip_id
  JOIN route r ON r.route_id=t.trip_route_id
  JOIN vehicle v ON v.vehicle_id=t.trip_vehicle_id
  JOIN driver d ON d.driver_id=t.trip_driver_id
  JOIN user u ON u.user_id=d.driver_user_id
  LEFT JOIN operator o ON o.operator_id=d.driver_operator_id
  LEFT JOIN transportassoc ta ON ta.assoc_id=o.operator_assoc_id`;

app.post('/api/bookings', auth(['commuter']), wrap((q, r) => {
  const c = commuterOf(q.user.user_id);
  const tripId = +q.body.trip_id, pax = Math.round(+q.body.passengers || 1), discount = !!q.body.discount;
  if (!tripId) return r.status(400).json({ error: 'Choose a trip.' });
  if (!(pax >= 1)) return r.status(400).json({ error: 'Invalid number of passengers.' });
  const trip = db.prepare('SELECT t.*,v.vehicle_type,v.passenger_capacity,dr.driver_user_id FROM trip t JOIN vehicle v ON v.vehicle_id=t.trip_vehicle_id JOIN driver dr ON dr.driver_id=t.trip_driver_id WHERE t.trip_id=?').get(tripId);
  if (!trip) return r.status(404).json({ error: 'Trip not found.' });
  if (!['scheduled', 'ongoing'].includes(trip.trip_status)) return r.status(400).json({ error: 'This trip is not open for booking.' });
  if (pax > trip.available_seats) return r.status(409).json({ error: 'Only ' + trip.available_seats + ' seat(s) left on this trip.' });
  const tf = tariffFor(trip.trip_route_id, trip.vehicle_type);
  if (!tf) return r.status(400).json({ error: 'No active fare is set for this route and vehicle type.' });
  const fare = discount ? tf.discounted_fare : tf.regular_fare, total = fare * pax;

  db.exec('BEGIN');
  try {
    const bid = Number(db.prepare('INSERT INTO booking(booking_commuter_id,booking_trip_id,booking_tariff_id,number_of_passengers,fare_per_passenger,total_fare) VALUES(?,?,?,?,?,?)').run(c.commuter_id, tripId, tf.tariff_id, pax, fare, total).lastInsertRowid);
    db.prepare('UPDATE trip SET available_seats=available_seats-? WHERE trip_id=?').run(pax, tripId);
    notify(q.user.user_id, 'Booking confirmed', `Seat(s) booked on trip #${tripId}. Total fare ₱${total}.`);
    notify(trip.driver_user_id, 'New booking', `${pax} passenger(s) booked on your trip #${tripId}.`);
    db.exec('COMMIT');
    r.json({ booking_id: bid, total_fare: total });
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}));

app.get('/api/bookings', auth(['commuter']), wrap((q, r) => {
  const c = commuterOf(q.user.user_id);
  r.json(db.prepare(BOOKING_SELECT + ' WHERE b.booking_commuter_id=? ORDER BY b.booking_id DESC LIMIT 100').all(c.commuter_id));
}));

app.post('/api/bookings/:id/cancel', auth(['commuter']), wrap((q, r) => {
  const c = commuterOf(q.user.user_id);
  const b = db.prepare('SELECT * FROM booking WHERE booking_id=? AND booking_commuter_id=?').get(+q.params.id, c.commuter_id);
  if (!b) return r.status(404).json({ error: 'Booking not found.' });
  if (b.booking_status !== 'confirmed') return r.status(400).json({ error: 'This booking can no longer be cancelled.' });
  const trip = db.prepare('SELECT trip_status FROM trip WHERE trip_id=?').get(b.booking_trip_id);
  if (trip && ['completed', 'cancelled'].includes(trip.trip_status)) return r.status(400).json({ error: 'This trip is already finished.' });
  db.exec('BEGIN');
  try {
    db.prepare("UPDATE booking SET booking_status='cancelled' WHERE booking_id=?").run(b.booking_id);
    db.prepare('UPDATE trip SET available_seats=available_seats+? WHERE trip_id=?').run(b.number_of_passengers, b.booking_trip_id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  r.json({ ok: true });
}));

/* ============================ complaints ============================ */
app.post('/api/complaints', auth(['commuter']), wrap((q, r) => {
  const c = commuterOf(q.user.user_id);
  const type = clean(q.body.complaint_type, 60), desc = clean(q.body.complaint_description, 1000);
  if (!type || !desc) return r.status(400).json({ error: 'Complaint type and description are required.' });
  const driverId = q.body.driver_id ? +q.body.driver_id : null;
  if (driverId && !db.prepare('SELECT 1 FROM driver WHERE driver_id=?').get(driverId)) return r.status(400).json({ error: 'Unknown driver.' });
  let vehicleId = q.body.vehicle_id ? +q.body.vehicle_id : null;
  if (driverId && !vehicleId) {
    const t = db.prepare("SELECT trip_vehicle_id FROM trip WHERE trip_driver_id=? AND trip_status IN ('scheduled','ongoing') ORDER BY departure_time LIMIT 1").get(driverId)
      || db.prepare('SELECT trip_vehicle_id FROM trip WHERE trip_driver_id=? ORDER BY departure_time DESC LIMIT 1').get(driverId);
    vehicleId = t ? t.trip_vehicle_id : null;
  }
  const id = Number(db.prepare('INSERT INTO complaint(complaint_commuter_id,complaint_driver_id,complaint_vehicle_id,complaint_type,complaint_description) VALUES(?,?,?,?,?)')
    .run(c.commuter_id, driverId, vehicleId, type, desc).lastInsertRowid);
  r.json({ complaint_id: id });
}));
app.get('/api/complaints', auth(['commuter']), wrap((q, r) => {
  const c = commuterOf(q.user.user_id);
  r.json(db.prepare(`SELECT c.*,d.driver_id,u.user_name driver_name,v.plate_number FROM complaint c
    LEFT JOIN driver d ON d.driver_id=c.complaint_driver_id LEFT JOIN user u ON u.user_id=d.driver_user_id
    LEFT JOIN vehicle v ON v.vehicle_id=c.complaint_vehicle_id WHERE c.complaint_commuter_id=? ORDER BY c.complaint_id DESC LIMIT 50`).all(c.commuter_id));
}));

/* ============================ vehicles (driver / operator) ============================ */
const DOC_KEYS = ['d_or', 'd_cr', 'd_dl', 'd_fr', 'd_ins', 'd_em', 'd_ph'];
function parseVehicle(b) {
  const vehicle_type = clean(b.vehicle_type || b.data?.vtype, 60);
  const plate_number = clean(b.plate_number || b.data?.plate, 20).toUpperCase().replace(/\s+/g, ' ');
  const passenger_capacity = Math.round(+((b.passenger_capacity ?? b.data?.seats) || 0));
  if (!vehicle_type) return { error: 'Choose a vehicle type.' };
  if (!plate_number) return { error: 'Plate number is required.' };
  if (!(passenger_capacity > 0 && passenger_capacity <= 80)) return { error: 'Enter a valid passenger capacity.' };
  const docs = {};
  for (const k of DOC_KEYS) {
    const x = b.docs?.[k];
    if (x) {
      if (typeof x.data !== 'string' || !/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,/.test(x.data) || x.data.length > 1.8e6) return { error: 'Invalid or too large file: ' + k };
      docs[k] = { name: clean(x.name, 80), data: x.data };
    }
  }
  return { vehicle_type, plate_number, passenger_capacity, docs, licence: clean(b.driver_licence_number, 40), licenceExpiry: clean(b.driver_licence_expiration, 20) };
}
const vOut = v => ({ id: v.vehicle_id, operator_id: v.vehicle_operator_id, plate: v.plate_number, vtype: v.vehicle_type, capacity: v.passenger_capacity, regno: v.vehicle_registration_number, status: v.vehicle_registration_status, docs: docKeys(v.vehicle_id) });
const saveDocs = (id, docs) => { const s = db.prepare('INSERT INTO vdocs VALUES(?,?,?,?) ON CONFLICT(vehicle_id,key) DO UPDATE SET name=excluded.name,data=excluded.data'); for (const k in docs) s.run(id, k, docs[k].name, docs[k].data); };

app.get('/api/vehicles', auth(['driver', 'operator']), wrap((q, r) => {
  const op = operatorOf(q.user.user_id);
  if (!op) return r.json([]);
  r.json(db.prepare('SELECT * FROM vehicle WHERE vehicle_operator_id=? ORDER BY vehicle_id DESC').all(op.operator_id).map(vOut));
}));

app.post('/api/vehicles', auth(['driver', 'operator']), wrap((q, r) => {
  const op = operatorOf(q.user.user_id);
  if (!op) return r.status(400).json({ error: 'No operator profile found for this account.' });
  const p = parseVehicle(q.body);
  if (p.error) return r.status(400).json({ error: p.error });
  if (DOC_KEYS.some(k => !p.docs[k])) return r.status(400).json({ error: 'Please attach all required documents.' });
  let id;
  try {
    id = Number(db.prepare('INSERT INTO vehicle(vehicle_operator_id,plate_number,vehicle_type,passenger_capacity) VALUES(?,?,?,?)').run(op.operator_id, p.plate_number, p.vehicle_type, p.passenger_capacity).lastInsertRowid);
  } catch { return r.status(409).json({ error: 'This plate number is already registered.' }); }
  saveDocs(id, p.docs);
  if (q.role === 'driver' && (p.licence || p.licenceExpiry)) db.prepare('UPDATE driver SET driver_licence_number=COALESCE(?,driver_licence_number),driver_licence_expiration=COALESCE(?,driver_licence_expiration) WHERE driver_user_id=?').run(p.licence || null, p.licenceExpiry || null, q.user.user_id);
  r.json({ id });
}));

app.put('/api/vehicles/:id', auth(['driver', 'operator']), wrap((q, r) => {
  const op = operatorOf(q.user.user_id);
  const v = db.prepare('SELECT * FROM vehicle WHERE vehicle_id=? AND vehicle_operator_id=?').get(+q.params.id, op ? op.operator_id : -1);
  if (!v) return r.status(404).json({ error: 'Vehicle not found.' });
  const p = parseVehicle(q.body);
  if (p.error) return r.status(400).json({ error: p.error });
  try { db.prepare("UPDATE vehicle SET plate_number=?,vehicle_type=?,passenger_capacity=?,vehicle_registration_status='pending' WHERE vehicle_id=?").run(p.plate_number, p.vehicle_type, p.passenger_capacity, v.vehicle_id); }
  catch { return r.status(409).json({ error: 'This plate number is already registered.' }); }
  saveDocs(v.vehicle_id, p.docs);
  if (q.role === 'driver' && (p.licence || p.licenceExpiry)) db.prepare('UPDATE driver SET driver_licence_number=COALESCE(?,driver_licence_number),driver_licence_expiration=COALESCE(?,driver_licence_expiration) WHERE driver_user_id=?').run(p.licence || null, p.licenceExpiry || null, q.user.user_id);
  r.json({ ok: true });
}));

app.get('/api/vehicles/:id/doc/:key', auth(), wrap((q, r) => {
  const v = db.prepare('SELECT vehicle_operator_id FROM vehicle WHERE vehicle_id=?').get(+q.params.id);
  if (!v) return r.status(404).json({ error: 'Not found' });
  const op = operatorOf(q.user.user_id);
  if (q.role === 'admin' ? !ipOk(q) : !(op && op.operator_id === v.vehicle_operator_id)) return r.status(404).json({ error: 'Not found' });
  const d = db.prepare('SELECT name,data FROM vdocs WHERE vehicle_id=? AND key=?').get(+q.params.id, q.params.key);
  if (!d) return r.status(404).json({ error: 'Document not found' });
  r.json(d);
}));

/* ============================ trips (driver / operator / admin) ============================ */
app.post('/api/trips', auth(['driver', 'admin']), wrap((q, r) => {
  const rd = +q.body.route_id, vid = +q.body.vehicle_id, dep = clean(q.body.departure_time, 40), arr = clean(q.body.arrival_time, 40) || null;
  if (!rd || !vid || !dep) return r.status(400).json({ error: 'Route, vehicle and departure time are required.' });
  if (isNaN(Date.parse(dep))) return r.status(400).json({ error: 'Invalid departure time.' });
  const route = db.prepare("SELECT * FROM route WHERE route_id=? AND route_status='active'").get(rd);
  if (!route) return r.status(400).json({ error: 'Unknown or inactive route.' });
  const v = db.prepare("SELECT * FROM vehicle WHERE vehicle_id=? AND vehicle_registration_status='approved'").get(vid);
  if (!v) return r.status(400).json({ error: 'Vehicle must be approved first.' });

  let driver;
  if (q.role === 'driver') {
    driver = driverOf(q.user.user_id);
    const op = operatorOf(q.user.user_id);
    if (!driver || !op || v.vehicle_operator_id !== op.operator_id) return r.status(403).json({ error: 'You can only schedule trips with your own approved vehicle.' });
  } else {
    driver = q.body.driver_id ? db.prepare('SELECT * FROM driver WHERE driver_id=?').get(+q.body.driver_id) : db.prepare('SELECT d.* FROM driver d JOIN operator o ON o.operator_id=d.driver_operator_id WHERE o.operator_id=? ORDER BY d.driver_id LIMIT 1').get(v.vehicle_operator_id);
    if (!driver) return r.status(400).json({ error: 'No driver is linked to this vehicle\u2019s operator.' });
  }
  const seats = Math.min(v.passenger_capacity, Math.max(1, Math.round(+q.body.available_seats || v.passenger_capacity)));
  const id = Number(db.prepare('INSERT INTO trip(trip_route_id,trip_vehicle_id,trip_driver_id,departure_time,arrival_time,available_seats) VALUES(?,?,?,?,?,?)').run(rd, vid, driver.driver_id, dep, arr, seats).lastInsertRowid);
  r.json({ trip_id: id });
}));

app.patch('/api/trips/:id/status', auth(['driver', 'admin']), wrap((q, r) => {
  const st = clean(q.body.status, 20);
  if (!['scheduled', 'ongoing', 'completed', 'cancelled'].includes(st)) return r.status(400).json({ error: 'Invalid status.' });
  const t = db.prepare('SELECT * FROM trip WHERE trip_id=?').get(+q.params.id);
  if (!t) return r.status(404).json({ error: 'Trip not found.' });
  if (q.role === 'driver') { const d = driverOf(q.user.user_id); if (!d || t.trip_driver_id !== d.driver_id) return r.status(403).json({ error: 'Not your trip.' }); }
  db.prepare('UPDATE trip SET trip_status=? WHERE trip_id=?').run(st, t.trip_id);
  if (st === 'completed') db.prepare("UPDATE booking SET booking_status='completed' WHERE booking_trip_id=? AND booking_status='confirmed'").run(t.trip_id);
  if (st === 'cancelled') db.prepare("UPDATE booking SET booking_status='cancelled' WHERE booking_trip_id=? AND booking_status='confirmed'").run(t.trip_id);
  r.json({ ok: true });
}));

app.get('/api/driver/state', auth(['driver']), wrap((q, r) => {
  const uid = q.user.user_id, d = driverOf(uid), op = operatorOf(uid);
  const trips = d ? db.prepare(`SELECT t.*,rt.route_name,rt.route_origin,rt.route_destination,v.plate_number,v.vehicle_type,v.passenger_capacity,
      (SELECT COUNT(*) FROM booking b WHERE b.booking_trip_id=t.trip_id AND b.booking_status='confirmed') bookings,
      (SELECT COALESCE(SUM(b.number_of_passengers),0) FROM booking b WHERE b.booking_trip_id=t.trip_id AND b.booking_status='confirmed') passengers
    FROM trip t JOIN route rt ON rt.route_id=t.trip_route_id JOIN vehicle v ON v.vehicle_id=t.trip_vehicle_id
    WHERE t.trip_driver_id=? ORDER BY CASE t.trip_status WHEN 'ongoing' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END, t.departure_time DESC LIMIT 60`).all(d.driver_id) : [];
  const bookings = d ? db.prepare(`SELECT b.*,t.departure_time,rt.route_name,c.commuter_firstname,c.commuter_lastname,cu.user_email AS commuter_email
    FROM booking b JOIN trip t ON t.trip_id=b.booking_trip_id JOIN route rt ON rt.route_id=t.trip_route_id
    JOIN commuter c ON c.commuter_id=b.booking_commuter_id JOIN user cu ON cu.user_id=c.commuter_user_id
    WHERE t.trip_driver_id=? ORDER BY b.booking_id DESC LIMIT 100`).all(d.driver_id) : [];
  const vehicles = op ? db.prepare('SELECT * FROM vehicle WHERE vehicle_operator_id=? ORDER BY vehicle_id DESC').all(op.operator_id).map(vOut) : [];
  const ratings = 0;
  r.json({ profile: pub(q.user), operator: op || null, driver: d || null, vehicles, trips, bookings, ratings });
}));

app.get('/api/driver/trips', auth(['driver']), wrap((q, r) => {
  const d = driverOf(q.user.user_id);
  if (!d) return r.json([]);
  r.json(db.prepare(`SELECT t.*,rt.route_name,rt.route_origin,rt.route_destination,v.plate_number,
      (SELECT COUNT(*) FROM booking b WHERE b.booking_trip_id=t.trip_id AND b.booking_status='confirmed') bookings
    FROM trip t JOIN route rt ON rt.route_id=t.trip_route_id JOIN vehicle v ON v.vehicle_id=t.trip_vehicle_id
    WHERE t.trip_driver_id=? ORDER BY t.departure_time DESC LIMIT 100`).all(d.driver_id));
}));

/* ============================ admin ============================ */
app.use('/api/admin', (q, r, next) => ipOk(q) ? next() : r.status(403).json({ error: 'Not allowed from this network.' }));

app.get('/api/admin/overview', auth(['admin']), wrap((q, r) => {
  const n = sql => db.prepare(sql).get().n;
  const revenue = db.prepare("SELECT COALESCE(SUM(total_fare),0) s FROM booking WHERE booking_status IN ('confirmed','completed')").get().s;
  const today = db.prepare("SELECT COALESCE(SUM(total_fare),0) s FROM booking WHERE booking_status IN ('confirmed','completed') AND date(booking_date)=date('now')").get().s;
  const kpi = {
    users: n('SELECT COUNT(*) n FROM user'), commuters: n('SELECT COUNT(*) n FROM commuter'), drivers: n('SELECT COUNT(*) n FROM driver'),
    operators: n('SELECT COUNT(*) n FROM operator'), vehicles: n('SELECT COUNT(*) n FROM vehicle'), routes: n("SELECT COUNT(*) n FROM route WHERE route_status='active'"),
    trips: n('SELECT COUNT(*) n FROM trip'), bookings: n('SELECT COUNT(*) n FROM booking'), revenue, today,
    openComplaints: n("SELECT COUNT(*) n FROM complaint WHERE complaint_status='open'"), pendingVehicles: n("SELECT COUNT(*) n FROM vehicle WHERE vehicle_registration_status='pending'")
  };
  const map = {};
  db.prepare("SELECT date(booking_date) d, COALESCE(SUM(total_fare),0) rev, COUNT(*) n FROM booking WHERE date(booking_date)>=date('now','-6 days') GROUP BY date(booking_date)").all().forEach(x => map[x.d] = x);
  const daily = [...Array(7)].map((_, i) => { const t = new Date(Date.now() - (6 - i) * 864e5), k = t.toISOString().slice(0, 10); return { d: k, rev: map[k]?.rev || 0, n: map[k]?.n || 0 }; });
  const recent = db.prepare(`SELECT b.booking_id,b.total_fare,b.booking_status,b.booking_date,rt.route_name,cu.user_name commuter
    FROM booking b JOIN trip t ON t.trip_id=b.booking_trip_id JOIN route rt ON rt.route_id=t.trip_route_id
    JOIN commuter c ON c.commuter_id=b.booking_commuter_id JOIN user cu ON cu.user_id=c.commuter_user_id
    ORDER BY b.booking_id DESC LIMIT 8`).all();
  r.json({ kpi, daily, recent });
}));

app.get('/api/admin/users', auth(['admin']), wrap((q, r) => {
  const rows = db.prepare(`SELECT u.user_id,u.user_name,u.user_email,u.account_status,u.created_at,
      (SELECT 1 FROM admin WHERE user_id=u.user_id) a,
      (SELECT 1 FROM driver WHERE driver_user_id=u.user_id) d,
      (SELECT 1 FROM operator WHERE operator_user_id=u.user_id) o,
      (SELECT 1 FROM commuter WHERE commuter_user_id=u.user_id) c,
      (SELECT COUNT(*) FROM booking b JOIN commuter cm ON cm.commuter_id=b.booking_commuter_id WHERE cm.commuter_user_id=u.user_id) bookings
    FROM user u ORDER BY u.user_id DESC`).all();
  r.json({ users: rows.map(u => ({ id: u.user_id, name: u.user_name, email: u.user_email, status: u.account_status, created: u.created_at, role: u.a ? 'admin' : u.d ? 'driver' : u.o ? 'operator' : u.c ? 'commuter' : '-', bookings: u.bookings })) });
}));
app.delete('/api/admin/users/:id', auth(['admin']), wrap((q, r) => { if (+q.params.id === q.user.user_id) return r.status(400).json({ error: 'You cannot delete yourself.' }); db.prepare('DELETE FROM user WHERE user_id=?').run(+q.params.id); r.json({ ok: true }); }));
app.post('/api/admin/users/:id/toggle', auth(['admin']), wrap((q, r) => {
  if (+q.params.id === q.user.user_id) return r.status(400).json({ error: 'You cannot suspend yourself.' });
  const u = db.prepare('SELECT account_status FROM user WHERE user_id=?').get(+q.params.id);
  if (!u) return r.status(404).json({ error: 'User not found.' });
  db.prepare('UPDATE user SET account_status=? WHERE user_id=?').run(u.account_status === 'active' ? 'suspended' : 'active', +q.params.id);
  r.json({ ok: true });
}));

app.get('/api/admin/vehicles', auth(['admin']), wrap((q, r) => r.json(db.prepare(`SELECT v.*,o.operator_name,o.operator_contact,o.registration_status AS operator_status,o.operator_user_id,u.user_email
  FROM vehicle v JOIN operator o ON o.operator_id=v.vehicle_operator_id JOIN user u ON u.user_id=o.operator_user_id
  ORDER BY CASE v.vehicle_registration_status WHEN 'pending' THEN 0 ELSE 1 END, v.vehicle_id DESC LIMIT 300`).all().map(v => ({ ...vOut(v), owner: v.operator_name, phone: v.operator_contact, email: v.user_email, operator_status: v.operator_status })))));
app.post('/api/admin/vehicles/:id/review', auth(['admin']), wrap((q, r) => {
  const v = db.prepare('SELECT * FROM vehicle WHERE vehicle_id=?').get(+q.params.id);
  if (!v) return r.status(404).json({ error: 'Vehicle not found.' });
  const st = clean(q.body.status, 20);
  if (!['approved', 'rejected'].includes(st)) return r.status(400).json({ error: 'Invalid decision.' });
  const regno = v.vehicle_registration_number || ('PUV-' + new Date().getFullYear() + '-' + String(v.vehicle_id).padStart(4, '0'));
  db.prepare('UPDATE vehicle SET vehicle_registration_status=?,vehicle_registration_number=? WHERE vehicle_id=?').run(st, st === 'approved' ? regno : v.vehicle_registration_number, v.vehicle_id);
  const op = db.prepare('SELECT operator_user_id FROM operator WHERE operator_id=?').get(v.vehicle_operator_id);
  if (op) notify(op.operator_user_id, 'Vehicle ' + st, `Plate ${v.plate_number}: ${st}. ${clean(q.body.remarks, 200)}`);
  r.json({ ok: true, regno });
}));

/* ---- routes ---- */
/* Parses the optional service area. Returns null (leave as is), {clear:true}, {error}, or {lat,lng,m}. */
function parseArea(b) {
  if (!('area_lat' in b) && !('area_lng' in b)) return null;
  const lat = String(b.area_lat ?? '').trim(), lng = String(b.area_lng ?? '').trim();
  if (!lat && !lng) return { clear: true };
  const la = Number(lat), lo = Number(lng), km = Number(String(b.area_radius_km ?? '').trim() || 3);
  if (!lat || !lng || !Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) return { error: 'Enter a valid latitude and longitude for the service area.' };
  if (!(km >= 0.1 && km <= 50)) return { error: 'The service area radius must be between 0.1 and 50 km.' };
  return { lat: la, lng: lo, m: Math.round(km * 1000) };
}
function saveArea(routeId, a) {
  if (!a) return;
  if (a.clear) { db.prepare('DELETE FROM route_area WHERE route_id=?').run(routeId); return; }
  db.prepare('INSERT INTO route_area(route_id,lat,lng,radius_m) VALUES(?,?,?,?) ON CONFLICT(route_id) DO UPDATE SET lat=excluded.lat,lng=excluded.lng,radius_m=excluded.radius_m').run(routeId, a.lat, a.lng, a.m);
}
app.get('/api/admin/routes', auth(['admin']), wrap((q, r) => r.json(db.prepare(ROUTE_WITH_AREA + ' ORDER BY r.route_name').all())));
app.post('/api/admin/routes', auth(['admin']), wrap((q, r) => {
  const b = q.body, name = clean(b.route_name, 80), o = clean(b.route_origin, 80), d = clean(b.route_destination, 80);
  if (!name || !o || !d) return r.status(400).json({ error: 'Route name, origin and destination are required.' });
  const area = parseArea(b); if (area && area.error) return r.status(400).json({ error: area.error });
  const id = Number(db.prepare('INSERT INTO route(route_name,route_origin,route_destination,route_description,route_status) VALUES(?,?,?,?,?)').run(name, o, d, clean(b.route_description, 300) || null, b.route_status === 'inactive' ? 'inactive' : 'active').lastInsertRowid);
  saveArea(id, area);
  r.json({ route_id: id });
}));
app.put('/api/admin/routes/:id', auth(['admin']), wrap((q, r) => {
  const b = q.body;
  const area = parseArea(b); if (area && area.error) return r.status(400).json({ error: area.error });
  db.prepare('UPDATE route SET route_name=?,route_origin=?,route_destination=?,route_description=?,route_status=? WHERE route_id=?')
    .run(clean(b.route_name, 80), clean(b.route_origin, 80), clean(b.route_destination, 80), clean(b.route_description, 300) || null, b.route_status === 'inactive' ? 'inactive' : 'active', +q.params.id);
  saveArea(+q.params.id, area);
  r.json({ ok: true });
}));

/* ---- tariffs ---- */
app.get('/api/admin/tariffs', auth(['admin']), wrap((q, r) => r.json(db.prepare('SELECT t.*,rt.route_name FROM tariff t JOIN route rt ON rt.route_id=t.tariff_route_id ORDER BY t.tariff_id DESC').all())));
app.post('/api/admin/tariffs', auth(['admin']), wrap((q, r) => {
  const b = q.body, rid = +b.tariff_route_id, vt = clean(b.vehicle_type, 60), reg = Math.round(+b.regular_fare), dis = Math.round(+b.discounted_fare), eff = clean(b.effective_date, 20);
  if (!rid || !vt || !(reg >= 0) || !(dis >= 0) || !eff) return r.status(400).json({ error: 'Route, vehicle type, fares and effective date are required.' });
  const id = Number(db.prepare('INSERT INTO tariff(tariff_route_id,vehicle_type,regular_fare,discounted_fare,effective_date,expiration_date,tariff_status) VALUES(?,?,?,?,?,?,?)').run(rid, vt, reg, dis, eff, clean(b.expiration_date, 20) || null, b.tariff_status === 'inactive' ? 'inactive' : 'active').lastInsertRowid);
  r.json({ tariff_id: id });
}));
app.put('/api/admin/tariffs/:id', auth(['admin']), wrap((q, r) => {
  const b = q.body;
  db.prepare('UPDATE tariff SET tariff_route_id=?,vehicle_type=?,regular_fare=?,discounted_fare=?,effective_date=?,expiration_date=?,tariff_status=? WHERE tariff_id=?')
    .run(+b.tariff_route_id, clean(b.vehicle_type, 60), Math.round(+b.regular_fare), Math.round(+b.discounted_fare), clean(b.effective_date, 20), clean(b.expiration_date, 20) || null, b.tariff_status === 'inactive' ? 'inactive' : 'active', +q.params.id);
  r.json({ ok: true });
}));

/* ---- transport associations + operators ---- */
app.get('/api/admin/associations', auth(['admin']), wrap((q, r) => r.json(db.prepare('SELECT * FROM transportassoc ORDER BY assoc_name').all())));
app.post('/api/admin/associations', auth(['admin']), wrap((q, r) => {
  const b = q.body, name = clean(b.assoc_name, 80);
  if (!name) return r.status(400).json({ error: 'Association name is required.' });
  const id = Number(db.prepare('INSERT INTO transportassoc(assoc_name,assoc_number,assoc_address,registration_status) VALUES(?,?,?,?)').run(name, clean(b.assoc_number, 40) || null, clean(b.assoc_address, 160) || null, b.registration_status === 'inactive' ? 'inactive' : 'active').lastInsertRowid);
  r.json({ assoc_id: id });
}));
app.put('/api/admin/associations/:id', auth(['admin']), wrap((q, r) => {
  const b = q.body;
  db.prepare('UPDATE transportassoc SET assoc_name=?,assoc_number=?,assoc_address=?,registration_status=? WHERE assoc_id=?').run(clean(b.assoc_name, 80), clean(b.assoc_number, 40) || null, clean(b.assoc_address, 160) || null, b.registration_status === 'inactive' ? 'inactive' : 'active', +q.params.id);
  r.json({ ok: true });
}));

app.get('/api/admin/operators', auth(['admin']), wrap((q, r) => r.json(db.prepare(`SELECT o.*,a.assoc_name,u.user_email,
    (SELECT COUNT(*) FROM vehicle v WHERE v.vehicle_operator_id=o.operator_id) vehicles,
    (SELECT COUNT(*) FROM driver d WHERE d.driver_operator_id=o.operator_id) drivers
  FROM operator o LEFT JOIN transportassoc a ON a.assoc_id=o.operator_assoc_id JOIN user u ON u.user_id=o.operator_user_id ORDER BY o.operator_id DESC`).all())));
app.patch('/api/admin/operators/:id', auth(['admin']), wrap((q, r) => {
  const st = clean(q.body.registration_status, 20);
  if (!['pending', 'approved', 'rejected', 'suspended'].includes(st)) return r.status(400).json({ error: 'Invalid status.' });
  db.prepare('UPDATE operator SET registration_status=? WHERE operator_id=?').run(st, +q.params.id);
  r.json({ ok: true });
}));

/* ---- trips (admin view) ---- */
app.get('/api/admin/trips', auth(['admin']), wrap((q, r) => r.json(db.prepare(`SELECT t.*,rt.route_name,rt.route_origin,rt.route_destination,v.plate_number,v.vehicle_type,
    u.user_name driver_name,o.operator_name,
    (SELECT COUNT(*) FROM booking b WHERE b.booking_trip_id=t.trip_id AND b.booking_status='confirmed') bookings
  FROM trip t JOIN route rt ON rt.route_id=t.trip_route_id JOIN vehicle v ON v.vehicle_id=t.trip_vehicle_id
  JOIN driver d ON d.driver_id=t.trip_driver_id JOIN user u ON u.user_id=d.driver_user_id
  LEFT JOIN operator o ON o.operator_id=d.driver_operator_id ORDER BY t.departure_time DESC LIMIT 200`).all())));

/* ---- complaints (admin view) ---- */
app.get('/api/admin/complaints', auth(['admin']), wrap((q, r) => r.json(db.prepare(`SELECT c.*,cu.user_name commuter_name,cu.user_email commuter_email,
    du.user_name driver_name,v.plate_number
  FROM complaint c
  LEFT JOIN commuter cm ON cm.commuter_id=c.complaint_commuter_id LEFT JOIN user cu ON cu.user_id=cm.commuter_user_id
  LEFT JOIN driver d ON d.driver_id=c.complaint_driver_id LEFT JOIN user du ON du.user_id=d.driver_user_id
  LEFT JOIN vehicle v ON v.vehicle_id=c.complaint_vehicle_id ORDER BY c.complaint_id DESC LIMIT 200`).all())));
app.patch('/api/admin/complaints/:id', auth(['admin']), wrap((q, r) => {
  const st = clean(q.body.complaint_status, 20);
  if (!['open', 'resolved', 'dismissed'].includes(st)) return r.status(400).json({ error: 'Invalid status.' });
  const a = db.prepare('SELECT admin_id FROM admin WHERE user_id=?').get(q.user.user_id);
  db.prepare('UPDATE complaint SET complaint_status=?,complaint_admin_id=? WHERE complaint_id=?').run(st, a ? a.admin_id : null, +q.params.id);
  r.json({ ok: true });
}));

/* ---- broadcast notifications ---- */
app.post('/api/admin/notifications', auth(['admin']), wrap((q, r) => {
  const title = clean(q.body.title, 120), msg = clean(q.body.message, 500), audience = clean(q.body.audience, 20) || 'all';
  if (!title || !msg) return r.status(400).json({ error: 'Title and message are required.' });
  let ids;
  if (audience === 'commuters') ids = db.prepare('SELECT commuter_user_id AS user_id FROM commuter').all().map(x => x.user_id);
  else if (audience === 'drivers') ids = db.prepare('SELECT driver_user_id AS user_id FROM driver').all().map(x => x.user_id);
  else if (audience === 'operators') ids = db.prepare('SELECT operator_user_id AS user_id FROM operator').all().map(x => x.user_id);
  else if (+q.body.user_id) ids = [+q.body.user_id];
  else ids = db.prepare('SELECT user_id FROM user').all().map(x => x.user_id);
  const ins = db.prepare('INSERT INTO notification(notif_user_id,notification_title,notification_message) VALUES(?,?,?)');
  db.exec('BEGIN'); try { ids.forEach(id => ins.run(id, title, msg)); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  r.json({ ok: true, sent: ids.length });
}));

/* ---- staff invites ---- */
app.get('/api/admin/invites', auth(['admin']), wrap((q, r) => r.json(db.prepare('SELECT code,email,expires,used FROM invites ORDER BY expires DESC LIMIT 50').all())));
app.post('/api/admin/invites', auth(['admin']), wrap((q, r) => {
  const email = clean(q.body.email, 120).toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return r.status(400).json({ error: 'Enter a valid email.' });
  const code = 'STAFF-' + crypto.randomBytes(4).toString('hex').toUpperCase();
  db.prepare('INSERT INTO invites(code,email,expires,by) VALUES(?,?,?,?)').run(code, email, Date.now() + 2592e5, q.user.user_id);
  r.json({ code, email });
}));

/* ============================ static ============================ */
app.get('/staff', (q, r) => { if (!ipOk(q)) return r.status(404).send('Not found'); r.set('X-Robots-Tag', 'noindex'); r.sendFile(path.join(__dirname, 'public', 'index.html')); });
app.use(express.static(path.join(__dirname, 'public')));
app.listen(PORT, HOST, () => {
  console.log('Mati City Transit running on http://localhost:' + PORT + (HOST === '127.0.0.1' ? ' (this computer only)' : ' (host ' + HOST + ')'));
  if (!STAFF_ACCESS_KEY) console.warn('WARNING: STAFF_ACCESS_KEY is not set. Anyone who can reach /staff can attempt an admin login.');
  if (ADMIN_INVITE_CODE === 'MATI-ADMIN-2026') console.warn('WARNING: change ADMIN_INVITE_CODE from the default before creating the first admin.');
});
