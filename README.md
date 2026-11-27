# Mati City Transit
1. Install Node 20.6+ (https://nodejs.org)
2. `cp .env.example .env` and set `JWT_SECRET`, `ADMIN_INVITE_CODE`, `GOOGLE_MAPS_API_KEY`
3. `npm install && npm start` then open http://localhost:3000

Data lives in the SQLite file `mati.db` (back it up). Passwords are bcrypt-hashed; sessions are 7-day JWTs.
In Google Cloud, restrict the Maps key to your site's HTTP referrer (e.g. `http://localhost:3000/*`).
Before going live: serve over HTTPS (reverse proxy such as Caddy/nginx) and keep `.env` out of git.
API: /api/register, /login, /me, /places, /tickets, /admin/users, /admin/verify/:code

## Administrator access
- The first page shows clients only. Staff open the unlisted address `/staff` (e.g. http://localhost:3000/staff).
- The first admin registers with `ADMIN_INVITE_CODE`; that code stops working once an admin exists.
- Every later admin needs a single-use invite code (bound to their email, valid 3 days) created in the Admin Portal.
- Admin sessions last 8 hours; 5 failed logins lock that account for 15 minutes.
- All admin endpoints are checked on the server, so hiding the link is only an extra layer.

Database: uses Node's built-in SQLite (node:sqlite), so there is nothing to compile. Needs Node 22.13 or newer.

## Locking down /staff
- `STAFF_ACCESS_KEY`: admin login and registration are refused by the server unless the correct key is entered first (5 wrong tries lock that IP for 15 minutes).
- `STAFF_ALLOWED_IPS`: optional list of IPs allowed to reach any admin endpoint; others get 404/403.
- `HOST=127.0.0.1` (default) means only the PC running the server can reach it. Set `0.0.0.0` only when hosting for others, and then use HTTPS.

## Driver / operator vehicle registration
Drivers sign up from the first page (Driver / Operator), submit vehicle details and 7 documents, then admins approve or reject them in Admin > Vehicles. Approved vehicles receive a registration number (PUV-YYYY-0001). Uploaded documents are stored inside `mati.db`: protect that file (Data Privacy Act).

## Bookings
Clients request a Tricycle or UV Express ride from the Ride tab (fare = base + per km, set in RATES in server.js). Online drivers with an approved vehicle see matching requests, accept, and move the trip through arrived, started and completed. Drivers cannot go online with an expired license, registration, franchise, insurance or emission test. Payment is cash to the driver.
