-- Mati City Transit - ERD schema
-- Every table/column below mirrors the supplied ERD (ERDmodel.pdf).
-- Three auxiliary tables (vdocs, invites, route_area) are NOT in the ERD: they only support
-- file uploads and admin invitations. Everything else is 1:1 with the ERD.

PRAGMA foreign_keys = ON;

-- ========== USER (base account) ==========
CREATE TABLE IF NOT EXISTS user (
  user_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_name       TEXT    NOT NULL,
  user_password   TEXT    NOT NULL,               -- bcrypt hash
  user_email      TEXT    NOT NULL UNIQUE,
  account_status  TEXT    NOT NULL DEFAULT 'active', -- active | suspended
  created_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- ========== COMMUTER (1:1 with user) ==========
CREATE TABLE IF NOT EXISTS commuter (
  commuter_id             INTEGER PRIMARY KEY AUTOINCREMENT,
  commuter_user_id        INTEGER NOT NULL UNIQUE REFERENCES user(user_id) ON DELETE CASCADE,
  commuter_firstname      TEXT    NOT NULL,
  commuter_lastname       TEXT    NOT NULL,
  commuter_address        TEXT,
  commuter_date_registered TEXT   NOT NULL DEFAULT (date('now'))
);

-- ========== ADMIN (1:1 with user) ==========
CREATE TABLE IF NOT EXISTS admin (
  admin_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL UNIQUE REFERENCES user(user_id) ON DELETE CASCADE,
  admin_name  TEXT    NOT NULL
);

-- ========== NOTIFICATION (N per user) ==========
CREATE TABLE IF NOT EXISTS notification (
  notification_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  notif_user_id        INTEGER NOT NULL REFERENCES user(user_id) ON DELETE CASCADE,
  notification_title   TEXT    NOT NULL,
  notification_message TEXT    NOT NULL,
  date_sent            TEXT    NOT NULL DEFAULT (datetime('now')),
  is_read              INTEGER NOT NULL DEFAULT 0
);

-- ========== TRANSPORT ASSOCIATION ==========
CREATE TABLE IF NOT EXISTS transportassoc (
  assoc_id            INTEGER PRIMARY KEY AUTOINCREMENT,
  assoc_name          TEXT    NOT NULL,
  assoc_number        TEXT    UNIQUE,
  assoc_address       TEXT,
  registration_status TEXT    NOT NULL DEFAULT 'active' -- active | inactive
);

-- ========== OPERATOR ==========
CREATE TABLE IF NOT EXISTS operator (
  operator_id            INTEGER PRIMARY KEY AUTOINCREMENT,
  operator_user_id       INTEGER NOT NULL UNIQUE REFERENCES user(user_id) ON DELETE CASCADE,
  operator_assoc_id      INTEGER REFERENCES transportassoc(assoc_id) ON DELETE SET NULL,
  operator_name          TEXT    NOT NULL,
  operator_contact       TEXT,
  operator_address       TEXT,
  registration_status    TEXT    NOT NULL DEFAULT 'pending' -- pending | approved | rejected | suspended
);

-- ========== DRIVER ==========
CREATE TABLE IF NOT EXISTS driver (
  driver_id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  driver_user_id            INTEGER NOT NULL UNIQUE REFERENCES user(user_id) ON DELETE CASCADE,
  driver_operator_id        INTEGER REFERENCES operator(operator_id) ON DELETE SET NULL,
  driver_licence_number     TEXT,
  driver_licence_expiration TEXT,
  driver_status             TEXT    NOT NULL DEFAULT 'active' -- active | suspended | expired
);

-- ========== ROUTE ==========
CREATE TABLE IF NOT EXISTS route (
  route_id          INTEGER PRIMARY KEY AUTOINCREMENT,
  route_name        TEXT    NOT NULL,
  route_origin      TEXT    NOT NULL,
  route_destination TEXT    NOT NULL,
  route_description TEXT,
  route_status      TEXT    NOT NULL DEFAULT 'active' -- active | inactive
);

-- ========== TARIFF ==========
CREATE TABLE IF NOT EXISTS tariff (
  tariff_id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tariff_route_id    INTEGER NOT NULL REFERENCES route(route_id) ON DELETE CASCADE,
  vehicle_type       TEXT    NOT NULL,
  regular_fare       INTEGER NOT NULL,
  discounted_fare    INTEGER NOT NULL,
  effective_date     TEXT    NOT NULL,
  expiration_date    TEXT,
  tariff_status      TEXT    NOT NULL DEFAULT 'active' -- active | inactive
);

-- ========== VEHICLE ==========
CREATE TABLE IF NOT EXISTS vehicle (
  vehicle_id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  vehicle_operator_id          INTEGER NOT NULL REFERENCES operator(operator_id) ON DELETE CASCADE,
  plate_number                 TEXT    NOT NULL UNIQUE,
  vehicle_type                 TEXT    NOT NULL,
  passenger_capacity           INTEGER NOT NULL,
  vehicle_registration_number  TEXT    UNIQUE,
  vehicle_registration_status  TEXT    NOT NULL DEFAULT 'pending' -- pending | approved | rejected
);

-- ========== TRIP (a scheduled run of a route) ==========
CREATE TABLE IF NOT EXISTS trip (
  trip_id           INTEGER PRIMARY KEY AUTOINCREMENT,
  trip_route_id     INTEGER NOT NULL REFERENCES route(route_id) ON DELETE CASCADE,
  trip_vehicle_id   INTEGER NOT NULL REFERENCES vehicle(vehicle_id) ON DELETE CASCADE,
  trip_driver_id    INTEGER NOT NULL REFERENCES driver(driver_id) ON DELETE CASCADE,
  departure_time    TEXT    NOT NULL,
  arrival_time      TEXT,
  available_seats   INTEGER NOT NULL,
  trip_status       TEXT    NOT NULL DEFAULT 'scheduled' -- scheduled | ongoing | completed | cancelled
);

-- ========== BOOKING (seat reservation on a trip) ==========
CREATE TABLE IF NOT EXISTS booking (
  booking_id            INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_commuter_id   INTEGER NOT NULL REFERENCES commuter(commuter_id) ON DELETE CASCADE,
  booking_trip_id       INTEGER NOT NULL REFERENCES trip(trip_id) ON DELETE CASCADE,
  booking_tariff_id     INTEGER NOT NULL REFERENCES tariff(tariff_id),
  booking_date          TEXT    NOT NULL DEFAULT (datetime('now')),
  number_of_passengers  INTEGER NOT NULL,
  fare_per_passenger    INTEGER NOT NULL,
  total_fare            INTEGER NOT NULL,
  booking_status        TEXT    NOT NULL DEFAULT 'confirmed' -- confirmed | cancelled | completed
);

-- ========== COMPLAINT ==========
CREATE TABLE IF NOT EXISTS complaint (
  complaint_id              INTEGER PRIMARY KEY AUTOINCREMENT,
  complaint_commuter_id     INTEGER REFERENCES commuter(commuter_id) ON DELETE SET NULL,
  complaint_driver_id       INTEGER REFERENCES driver(driver_id) ON DELETE SET NULL,
  complaint_vehicle_id      INTEGER REFERENCES vehicle(vehicle_id) ON DELETE SET NULL,
  complaint_admin_id        INTEGER REFERENCES admin(admin_id) ON DELETE SET NULL,
  complaint_type            TEXT    NOT NULL,
  complaint_description     TEXT    NOT NULL,
  complaint_date_submitted  TEXT    NOT NULL DEFAULT (datetime('now')),
  complaint_status          TEXT    NOT NULL DEFAULT 'open' -- open | resolved | dismissed
);

-- ========== AUXILIARY (outside the ERD) ==========
-- Uploaded vehicle documents; kept out of the ERD because the ERD has no blob store.
CREATE TABLE IF NOT EXISTS vdocs (
  vehicle_id INTEGER NOT NULL REFERENCES vehicle(vehicle_id) ON DELETE CASCADE,
  key        TEXT    NOT NULL,
  name       TEXT,
  data       TEXT    NOT NULL,
  PRIMARY KEY (vehicle_id, key)
);

-- Single-use admin invitation codes (admin registration only).
CREATE TABLE IF NOT EXISTS invites (
  code    TEXT PRIMARY KEY,
  email   TEXT    NOT NULL,
  expires INTEGER NOT NULL,
  used    INTEGER NOT NULL DEFAULT 0,
  by      INTEGER
);

-- Service area of a route (outside the ERD). The Ride tab compares the passenger's location with this
-- circle so a commuter only sees routes/tariffs that operate where they are. No row = city-wide.
CREATE TABLE IF NOT EXISTS route_area (
  route_id  INTEGER PRIMARY KEY REFERENCES route(route_id) ON DELETE CASCADE,
  lat       REAL    NOT NULL,
  lng       REAL    NOT NULL,
  radius_m  INTEGER NOT NULL
);

-- ========== Indexes (the ERD lists indexes on every entity) ==========
CREATE INDEX IF NOT EXISTS ix_commuter_user   ON commuter(commuter_user_id);
CREATE INDEX IF NOT EXISTS ix_admin_user      ON admin(user_id);
CREATE INDEX IF NOT EXISTS ix_notif_user      ON notification(notif_user_id, is_read);
CREATE INDEX IF NOT EXISTS ix_operator_user   ON operator(operator_user_id);
CREATE INDEX IF NOT EXISTS ix_operator_assoc  ON operator(operator_assoc_id);
CREATE INDEX IF NOT EXISTS ix_driver_user     ON driver(driver_user_id);
CREATE INDEX IF NOT EXISTS ix_driver_operator ON driver(driver_operator_id);
CREATE INDEX IF NOT EXISTS ix_tariff_route    ON tariff(tariff_route_id);
CREATE INDEX IF NOT EXISTS ix_vehicle_operator ON vehicle(vehicle_operator_id);
CREATE INDEX IF NOT EXISTS ix_trip_route      ON trip(trip_route_id);
CREATE INDEX IF NOT EXISTS ix_trip_vehicle    ON trip(trip_vehicle_id);
CREATE INDEX IF NOT EXISTS ix_trip_driver     ON trip(trip_driver_id);
CREATE INDEX IF NOT EXISTS ix_trip_departure  ON trip(departure_time);
CREATE INDEX IF NOT EXISTS ix_booking_commuter ON booking(booking_commuter_id);
CREATE INDEX IF NOT EXISTS ix_booking_trip    ON booking(booking_trip_id);
CREATE INDEX IF NOT EXISTS ix_complaint_status ON complaint(complaint_status);
