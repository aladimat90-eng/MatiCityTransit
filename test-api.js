/* End-to-end API smoke test. Run: node --env-file=.env test-api.js */
const { DatabaseSync } = require('node:sqlite');
const BASE = 'http://127.0.0.1:' + (process.env.PORT || 3000);
const STAFF = process.env.STAFF_ACCESS_KEY || '';
const DB = process.env.DB_FILE || 'mati.db';

async function call(method, path, body, token) {
  const r = await fetch(BASE + '/api/' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(STAFF ? { 'X-Staff-Key': STAFF } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(path + ' -> ' + r.status + ' ' + (j.error || '')); e.status = r.status; throw e; }
  return j;
}
const ok = m => console.log('  ok:', m);
let pass = 0, fail = 0;
async function step(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.log('  FAIL:', name, '-', e.message); } }

(async () => {
  const adminEmail = 'erd-admin@example.com', adminPw = 'secret1';
  let adminTok;
  await step('admin register/login', async () => {
    try { await call('POST', 'register', { role: 'admin', name: 'ERD Admin', email: adminEmail, phone: '09170000000', password: adminPw, inviteCode: process.env.ADMIN_INVITE_CODE }); ok('admin registered'); }
    catch (e) { if (e.status !== 409 && e.status !== 400) throw e; }
    adminTok = (await call('POST', 'login', { role: 'admin', id: adminEmail, password: adminPw })).token; ok('admin logged in');
  });

  const stamp = Date.now();
  const driverEmail = `erd-driver-${stamp}@example.com`, commuterEmail = `erd-commuter-${stamp}@example.com`, pw = 'secret1';
  let driverTok, commuterTok, vehicleId, routeId, tariffId, tripId, bookingId, complaintId;
  let operatorId;

  await step('driver register/login', async () => {
    await call('POST', 'register', { role: 'driver', name: 'Test Driver', email: driverEmail, phone: '09181111111', address: 'Dahican', password: pw });
    driverTok = (await call('POST', 'login', { role: 'driver', id: driverEmail, password: pw })).token;
    const st = await call('GET', 'driver/state', null, driverTok);
    operatorId = st.operator.operator_id; ok('driver logged in, operator #' + operatorId);
  });

  await step('insert approved vehicle (direct, docs skipped)', async () => {
    const db = new DatabaseSync(DB); db.exec('PRAGMA foreign_keys=ON;');
    vehicleId = Number(db.prepare("INSERT INTO vehicle(vehicle_operator_id,plate_number,vehicle_type,passenger_capacity,vehicle_registration_number,vehicle_registration_status) VALUES(?,?,?,?,?,?)").run(operatorId, 'TEST-' + stamp, 'Tricycle', 4, 'PUV-TEST-' + stamp, 'approved').lastInsertRowid);
    db.close(); ok('vehicle #' + vehicleId);
  });

  await step('admin: association + route + tariff', async () => {
    const a = await call('POST', 'admin/associations', { assoc_name: 'Test TODA ' + stamp, assoc_number: 'T-' + stamp }, adminTok); ok('association #' + a.assoc_id);
    const r = await call('POST', 'admin/routes', { route_name: 'Test Route ' + stamp, route_origin: 'City Proper', route_destination: 'Dahican', route_description: 'Test' }, adminTok); routeId = r.route_id; ok('route #' + routeId);
    const t = await call('POST', 'admin/tariffs', { tariff_route_id: routeId, vehicle_type: 'Tricycle', regular_fare: 15, discounted_fare: 12, effective_date: '2020-01-01' }, adminTok); tariffId = t.tariff_id; ok('tariff #' + tariffId);
  });

  await step('driver schedules trip', async () => {
    const dep = new Date(Date.now() + 3600e3).toISOString();
    const r = await call('POST', 'trips', { route_id: routeId, vehicle_id: vehicleId, departure_time: dep, available_seats: 4 }, driverTok); tripId = r.trip_id; ok('trip #' + tripId);
  });

  await step('commuter register/login + browse', async () => {
    await call('POST', 'register', { role: 'commuter', first: 'Test', last: 'Commuter', email: commuterEmail, address: 'Mati', password: pw });
    commuterTok = (await call('POST', 'login', { role: 'commuter', id: commuterEmail, password: pw })).token;
    const routes = await call('GET', 'routes', null, commuterTok); if (!routes.length) throw new Error('no routes');
    const trips = await call('GET', 'trips?route_id=' + routeId, null, commuterTok); if (!trips.length) throw new Error('no trips'); ok('sees ' + trips.length + ' trip(s)');
  });

  await step('commuter books + cancels', async () => {
    const b = await call('POST', 'bookings', { trip_id: tripId, passengers: 2, discount: true }, commuterTok); bookingId = b.booking_id; ok('booking #' + bookingId + ' total ₱' + b.total_fare);
    const list = await call('GET', 'bookings', null, commuterTok); if (!list.length) throw new Error('booking not listed');
    await call('POST', 'bookings/' + bookingId + '/cancel', {}, commuterTok); ok('cancelled booking');
    const after = await call('GET', 'bookings', null, commuterTok); if (after[0].booking_status !== 'cancelled') throw new Error('not cancelled'); ok('status cancelled');
  });

  await step('commuter files complaint; admin resolves', async () => {
    const c = await call('POST', 'complaints', { complaint_type: 'Overcharging', complaint_description: 'Charged extra' }, commuterTok); complaintId = c.complaint_id; ok('complaint #' + complaintId);
    const mine = await call('GET', 'complaints', null, commuterTok); if (!mine.length) throw new Error('not listed');
    const all = await call('GET', 'admin/complaints', null, adminTok); if (!all.length) throw new Error('admin sees none');
    await call('PATCH', 'admin/complaints/' + complaintId, { complaint_status: 'resolved' }, adminTok); ok('resolved');
  });

  await step('driver sees bookings/trips; trip status flow', async () => {
    await call('POST', 'bookings', { trip_id: tripId, passengers: 1 }, commuterTok);
    const st = await call('GET', 'driver/state', null, driverTok); if (!st.bookings.length) throw new Error('driver sees no bookings'); ok('driver bookings: ' + st.bookings.length);
    await call('PATCH', 'trips/' + tripId + '/status', { status: 'ongoing' }, driverTok); ok('trip ongoing');
    await call('PATCH', 'trips/' + tripId + '/status', { status: 'completed' }, driverTok); ok('trip completed');
  });

  await step('notifications + admin notification broadcast', async () => {
    const n = await call('GET', 'notifications', null, commuterTok); if (!n.length) throw new Error('no notifications for commuter'); ok('commuter notifications: ' + n.length);
    const s = await call('POST', 'admin/notifications', { audience: 'commuters', title: 'Hello', message: 'Test broadcast' }, adminTok); ok('broadcast to ' + s.sent);
  });

  await step('admin overview + lists', async () => {
    const o = await call('GET', 'admin/overview', null, adminTok); ok('kpi users=' + o.kpi.users + ' bookings=' + o.kpi.bookings + ' revenue=' + o.kpi.revenue);
    await call('GET', 'admin/users', null, adminTok);
    await call('GET', 'admin/vehicles', null, adminTok);
    await call('GET', 'admin/routes', null, adminTok);
    await call('GET', 'admin/tariffs', null, adminTok);
    await call('GET', 'admin/operators', null, adminTok);
    await call('GET', 'admin/trips', null, adminTok); ok('admin lists reachable');
  });

  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
