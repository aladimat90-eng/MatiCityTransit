# Mati City Transit

A transportation management system for Mati City built with Express + Node's built-in SQLite.
The database now follows the supplied **ERD model** (users, commuters, admins, drivers, operators,
transport associations, routes, tariffs, vehicles, trips, bookings, complaints, notifications).

---

## 1. Quick start

```bash
# 1. Install Node 22.13+ (this project uses node:sqlite, no native build needed)
# 2. Configure environment
cp .env.example .env          # if you do not already have .env
#   set JWT_SECRET, ADMIN_INVITE_CODE, STAFF_ACCESS_KEY

# 3. Install deps and start
npm install
npm start                     # http://localhost:3000 (or PORT from .env)
```

- Clients use `/` and `/staff` is the unlisted admin entrance.
- The **first admin** registers at `/staff → Register here` using `ADMIN_INVITE_CODE`.
- Later admins need a single-use invite (Admin → Staff).

> Maps and journey planning use **Leaflet + OpenStreetMap** (tiles, Nominatim geocoding,
> OSRM routing, Overpass for nearby landmarks and stops). No API key or billing is needed —
> the browser just needs internet access. "Near you" asks for location permission once and
> lists the nearest landmarks and transit stops within 900 m, with Wikipedia geosearch as
> an instant fallback while Overpass responds. Free transit routing is not available for
> Mati City, so route options are **by road**; scheduled trips come from the app's own
> `trip` table.

---

## 2. Database: the ERD in one picture

```mermaid
erDiagram
    user ||--o| commuter : has
    user ||--o| admin : has
    user ||--o| operator : has
    user ||--o| driver : has
    user ||--o{ notification : receives

    transportassoc ||--o{ operator : registers
    operator ||--o{ driver : employs
    operator ||--o{ vehicle : owns

    route ||--o{ tariff : prices
    route ||--o{ trip : schedules

    vehicle ||--o{ trip : assigned_to
    driver  ||--o{ trip : drives

    trip ||--o{ booking : receives
    tariff ||--o{ booking : determines
    commuter ||--o{ booking : makes

    commuter ||--o{ complaint : submits
    driver   ||--o{ complaint : involved_in
    vehicle  ||--o{ complaint : involved_in
    admin    ||--o{ complaint : handles
```

### Entities (exactly the ERD's columns)

| Table | Purpose | Key columns |
|---|---|---|
| `user` | base account for every person | `user_id`, `user_name`, `user_email`, `user_password`, `account_status`, `created_at` |
| `commuter` | rider profile (1:1 with user) | `commuter_user_id`, first/last name, address, date registered |
| `admin` | staff profile (1:1) | `user_id`, `admin_name` |
| `operator` | transport operator/owner | `operator_user_id`, `operator_assoc_id`, name, contact, address, registration status |
| `driver` | driver profile | `driver_user_id`, `driver_operator_id`, licence no/expiry, status |
| `transportassoc` | TODA / cooperative | name, number, address, status |
| `route` | a fixed origin → destination line | name, origin, destination, description, status |
| `tariff` | fare for a route + vehicle type | `tariff_route_id`, vehicle type, regular/discounted fare, effective/expiration |
| `vehicle` | a PUV owned by an operator | `vehicle_operator_id`, plate, type, capacity, registration no/status |
| `trip` | one scheduled run of a route | `trip_route_id`, `trip_vehicle_id`, `trip_driver_id`, departure/arrival, seats, status |
| `booking` | a commuter's seat reservation on a trip | `booking_commuter_id`, `booking_trip_id`, `booking_tariff_id`, passengers, fare |
| `complaint` | complaint against a driver/vehicle | commuter/driver/vehicle/admin refs, type, description, status |
| `notification` | message to a user | `notif_user_id`, title, message, date, is_read |

Two **auxiliary** tables are *not* in the ERD and only exist to support app features:

- `vdocs` — uploaded vehicle document blobs (the ERD has no file storage).
- `invites` — single-use admin invitation codes (auth plumbing).

### How the old schema was mapped

| Old | New (ERD) |
|---|---|
| `users.role='client'` | `user` + `commuter` |
| `users.role='admin'` | `user` + `admin` |
| `users.role='driver'` | `user` + `operator` (auto) + `driver` |
| `users.phone` | `operator.operator_contact` (operators/drivers); commuters have no phone column in the ERD |
| `places` (Home/Work) | removed → `commuter.commuter_address` |
| `tickets` | removed → `booking` (a booked seat replaces a ticket) |
| `vehicles` + JSON `data` | `vehicle` ERD columns |
| `bookings` (on-demand ride) | `booking` (seat on a scheduled `trip`) |
| — | new: `transportassoc`, `operator`, `route`, `tariff`, `trip`, `complaint`, `notification` |

---

## 3. How the migration works (and how to repeat it)

`migrate.js` is a **one-time** converter. It is safe to keep in the repo:

1. Opens `mati.db`, checkpoints WAL.
2. Copies the database to `mati.db.backup-<timestamp>`.
3. Reads old `users` (and `places` for addresses).
4. Drops the legacy tables (`users`, `tickets`, `places`, `vehicles`, `vdocs`, `bookings`, `declines`, `invites`).
5. Applies `schema.sql`.
6. Re-inserts each old account as `user` + the correct subtype row.

Run it once:

```bash
npm run migrate
```

Running it again is a no-op: it detects that the legacy `users` table is gone and only
applies `CREATE TABLE IF NOT EXISTS`. Restore from the backup file if anything looks wrong.

`schema.sql` is the single source of truth for the schema. `server.js` also executes it on
every boot (`CREATE TABLE IF NOT EXISTS`), so a fresh empty database is created automatically.

---

## 4. Roles and flows

### Commuter (`/`)
1. Register → login.
2. **Ride** tab → pick a route → pick a scheduled trip → book seats
   (regular or discounted fare from the active `tariff`).
3. **Bookings** tab → see/cancel bookings.
4. **Account** → file a complaint; see complaint history.
5. Home → notifications (booking confirmations, admin broadcasts).

### Driver / Operator (choose *Driver / Operator* on the landing page)
1. Register → this creates a `user` + an `operator` (auto) + a `driver`.
2. **Vehicles** → register a vehicle (type, plate, capacity, licence, 7 documents).
3. Admin approves the vehicle → it gets a registration number (`PUV-YYYY-0001`).
4. **Trips** → schedule a trip on a route with an approved vehicle.
5. Move the trip through `scheduled → ongoing → completed` (or cancel).
6. See bookings for your trips and your trip history.

### Admin (`/staff`)
1. First admin: register with `ADMIN_INVITE_CODE`; later admins need an email-bound invite.
2. Tabs: **Overview, Users, Vehicles, Routes & fares, Associations, Trips, Complaints, Notifications, Staff**.
3. Create routes, then add tariffs per route + vehicle type (this is what makes trips bookable).
4. Approve/reject vehicles and operators; resolve/dismiss complaints; broadcast notifications.

---

## 5. API reference

All endpoints return JSON. Send `Authorization: Bearer <jwt>` after login.
Admin register/login additionally require `X-Staff-Key` when `STAFF_ACCESS_KEY` is set.

### Auth
| Method | Path | Notes |
|---|---|---|
| GET | `/api/config` | staff-key flag, map center |
| POST | `/api/register` | `role`: `commuter`\|`driver`\|`operator`\|`admin` |
| POST | `/api/login` | `{ role, id(email), password }` |
| GET | `/api/me` | current profile |

### Commuter
| Method | Path | Notes |
|---|---|---|
| GET | `/api/routes` | active routes |
| GET | `/api/trips?route_id=` | bookable trips + current fare |
| POST | `/api/bookings` | `{ trip_id, passengers, discount }` |
| GET | `/api/bookings` | my bookings |
| POST | `/api/bookings/:id/cancel` | restores seats |
| POST/GET | `/api/complaints` | file / list my complaints |
| GET | `/api/notifications` | my notifications |
| PATCH | `/api/notifications/:id/read` | mark one read |
| POST | `/api/notifications/read-all` | mark all read |

### Driver / operator
| Method | Path | Notes |
|---|---|---|
| GET | `/api/vehicles` | my operator's vehicles |
| POST/PUT | `/api/vehicles[/:id]` | register/update + docs |
| GET | `/api/vehicles/:id/doc/:key` | download a document |
| POST | `/api/trips` | `{ route_id, vehicle_id, departure_time, ... }` |
| PATCH | `/api/trips/:id/status` | `scheduled`\|`ongoing`\|`completed`\|`cancelled` |
| GET | `/api/driver/state` | profile + operator + vehicles + trips + bookings |
| GET | `/api/driver/trips` | trip history |

### Admin
| Method | Path | Notes |
|---|---|---|
| GET | `/api/admin/overview` | KPIs, 7-day revenue, recent bookings |
| GET/DELETE | `/api/admin/users[/:id]` | list / delete |
| POST | `/api/admin/users/:id/toggle` | suspend / reactivate |
| GET | `/api/admin/vehicles` | registrations |
| POST | `/api/admin/vehicles/:id/review` | approve/reject |
| GET/POST/PUT | `/api/admin/routes[/:id]` | routes |
| GET/POST/PUT | `/api/admin/tariffs[/:id]` | fares |
| GET/POST/PUT | `/api/admin/associations[/:id]` | TODAs/cooperatives |
| GET/PATCH | `/api/admin/operators[/:id]` | approve/suspend operators |
| GET | `/api/admin/trips` | all trips |
| GET/PATCH | `/api/admin/complaints[/:id]` | handle complaints |
| POST | `/api/admin/notifications` | broadcast (`audience`: all/commuters/drivers/operators) |
| GET/POST | `/api/admin/invites` | admin invites |

---

## 6. Teaching: how to add or change a feature (the pattern)

This is the same loop we used to rebuild the database. Follow it for any change.

**Step 1 — Model it in the ERD first.**
Decide the entity/column and its foreign keys. Write it in `schema.sql`
(`CREATE TABLE IF NOT EXISTS` / new column). Example: add a `rating` to `booking`:

```sql
ALTER TABLE booking ADD COLUMN rating INTEGER;
```
For a brand-new database you would put `rating INTEGER` directly in the `CREATE TABLE booking`
block; SQLite has no `ADD COLUMN IF NOT EXISTS`, so for an existing DB run the `ALTER` once
(or add a tiny migration step).

**Step 2 — Write the query in `server.js`.**
Keep SQL in prepared statements. Example:

```js
app.post('/api/bookings/:id/rate', auth(['commuter']), wrap((q, r) => {
  const n = Math.round(+q.body.rating);
  if (!(n >= 1 && n <= 5)) return r.status(400).json({ error: '1-5 only' });
  db.prepare('UPDATE booking SET rating=? WHERE booking_id=?').run(n, +q.params.id);
  r.json({ ok: true });
}));
```

**Step 3 — Protect it.**
Use `auth([...roles])`. Admins are `auth(['admin'])`; commuters `auth(['commuter'])`.
Anything under `/api/admin` is also network-gated. Validate at the boundary (`clean()`,
number checks), never trust the client.

**Step 4 — Call it from `public/app.js`.**
`api('bookings/' + id + '/rate', { method: 'POST', body: { rating: 5 } })`, then render the
result into the relevant pane. Reuse the existing helpers: `box()`, `empty()`, `thead()`,
`php()`, `fd()`, `ft()`, `ic()`, `esc()`.

**Step 5 — Verify.**
Add a case to `test-api.js`, run the server, then `npm test`. Open the page in a browser and
click through the role that owns the feature. Check the console for errors.

> Rule of thumb: **schema → server endpoint → role guard → UI → test**. Each layer only talks
> to the one next to it, which is why the ERD could change without rewriting the auth code.

---

## 7. Security notes

- `SERVER` binds to `127.0.0.1` by default (only this machine). Set `HOST=0.0.0.0` only behind HTTPS.
- `STAFF_ACCESS_KEY` gates admin login/registration; `STAFF_ALLOWED_IPS` can restrict admin
  endpoints to specific IPs.
- Passwords are bcrypt-hashed; sessions are 7-day JWTs (8h for admins).
- `mati.db` contains personal data and uploaded documents — treat it as sensitive
  (Data Privacy Act) and back it up.
- The `.env` file is git-ignored; keep it out of source control.

---

## 8. Files

| File | What it is |
|---|---|
| `server.js` | Express API + schema boot |
| `schema.sql` | ERD tables + indexes (source of truth) |
| `migrate.js` | one-time legacy → ERD converter (backs up first) |
| `public/index.html` | shell, styles, screen markup |
| `public/app.js` | all client/driver/admin frontend logic |
| `test-api.js` | end-to-end API smoke test (`npm test`) |
| `mati.db` | SQLite database (WAL mode) |
