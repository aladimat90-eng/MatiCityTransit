/* ============================================================
   Mati City Transit — frontend logic (ERD-backed)
   Talks to the Express API in server.js.
   ============================================================ */
const $ = id => document.getElementById(id);
const CFG = { CENTER: { lat: 6.9553, lng: 126.2167 } };
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } }
};
let me = null, tok = store.get('tok', null), maps = {}, pos = CFG.CENTER, ROLE = 'client';
let uloc = store.get('uloc', null);
if (uloc && Number.isFinite(uloc.lat) && Number.isFinite(uloc.lng)) pos = { lat: uloc.lat, lng: uloc.lng };
let SK = ''; try { SK = sessionStorage.getItem('sk') || ''; } catch { }
let DTAB = 'home', DS = {}, ATAB = 'over', AU = [], AV = [], ART = [], ATA = [];

const ic = n => `<svg class="ic"><use href="#i-${n}"/></svg>`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const php = n => '₱' + Number(n || 0).toLocaleString();
const fd = t => t ? new Date(t).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' }) : '-';
const ft = t => t ? new Date(t).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '-';
const thead = h => '<tr>' + h.map(x => `<th>${x}</th>`).join('') + '</tr>';
const box = h => `<div class="box">${h}</div>`;
const empty = t => `<div class="c" style="color:var(--mut)">${t}</div>`;

const api = async (p, o = {}) => {
  const r = await fetch('/api/' + p, {
    method: o.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}), ...(SK ? { 'X-Staff-Key': SK } : {}) },
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
};

/* ============================ navigation ============================ */
function go(id) {
  if (id === 'role') enter('client', 1);
  document.querySelectorAll('.s').forEach(s => s.classList.toggle('on', s.id === id));
  $('nav0').classList.toggle('on', ['home', 'plan', 'trip', 'ride', 'tickets', 'account'].includes(id));
  document.querySelectorAll('#nav0 button[data-g]').forEach(b => b.classList.toggle('a', b.dataset.g === (id === 'trip' ? 'plan' : id)));
  if (me && $('nvname')) { $('nvname').textContent = me.name || 'Account'; $('nvmail').textContent = me.email || ''; $('nvav').textContent = String(me.name || 'U').trim().charAt(0); }
  scrollTo(0, 0);
  if (id === 'home') { head(); initMap('map1'); near(); notes(); nextRide(); fareFinder(); }
  if (id === 'plan') initMap('map2');
  if (id === 'driver') dash();
  if (id === 'ride') ride();
  if (id === 'tickets') bookings();
  if (id === 'account') acct();
  if (id === 'admin') adm();
}
document.querySelectorAll('#nav0 button[data-g]').forEach(b => b.onclick = () => go(b.dataset.g));

function enter(r, skip) {
  ROLE = r; const d = r === 'driver';
  const t = (s, x) => { const e = document.querySelector(s); if (e) e.textContent = x; };
  t('#login .hero h2', d ? 'Driver & Operator Portal' : 'Welcome Aboard!');
  t('#login .hero p', d ? 'Register and manage your trips and vehicles.' : 'Your journey around Mati City starts here.');
  t('#register .hero h2', d ? 'Driver / Operator Sign Up' : 'Create Your Account');
  if (!skip) go('login');
}

/* ============================ auth ============================ */
async function reg(role) {
  const a = role === 'admin', v = i => $(i).value.trim(), E = $(a ? 'a_err' : 'r_err'); E.textContent = '';
  let b;
  if (a) b = { role: 'admin', name: v('an'), email: v('aem'), phone: v('ac'), password: v('aw'), inviteCode: v('aic') };
  else if (role === 'driver') b = { role: 'driver', name: [v('rf'), v('rm'), v('rl')].filter(Boolean).join(' '), address: v('raddr'), email: v('re'), phone: v('rp'), password: v('rw') };
  else b = { role: 'commuter', first: v('rf'), middle: v('rm'), last: v('rl'), address: v('raddr'), email: v('re'), phone: v('rp'), password: v('rw') };
  if (v(a ? 'aw' : 'rw') !== v(a ? 'aw2' : 'rc')) return E.textContent = 'Passwords do not match.';
  if (!$(a ? 'at' : 'rt').checked) return E.textContent = 'Please accept the agreement to continue.';
  try { await api('register', { method: 'POST', body: b }); toast('Registration successful. Please log in.'); go(a ? 'alogin' : 'login'); }
  catch (e) { E.textContent = e.message; }
}
async function login(role) {
  const a = role === 'admin', E = $(a ? 'ae_err' : 'le_err'); E.textContent = '';
  try {
    const r = await api('login', { method: 'POST', body: { role, id: $(a ? 'ae' : 'le').value.trim(), password: $(a ? 'ap' : 'lp').value } });
    tok = r.token; me = r.user; store.set('tok', tok); go(a ? 'admin' : role === 'driver' ? 'driver' : 'home');
  } catch (e) {
    E.textContent = e.message;
    if (/staff access key/i.test(e.message)) { SK = ''; go('skey'); }
  }
}
function logout() { tok = me = null; store.set('tok', null); go('role'); }
async function skeyGo() {
  SK = $('sk').value.trim();
  try { await api('staff/check', { method: 'POST', body: {} }); try { sessionStorage.setItem('sk', SK); } catch { } $('sk_err').textContent = ''; go('alogin'); }
  catch (e) { SK = ''; $('sk_err').textContent = e.message; }
}

/* ============================ home ============================ */
function head() {
  const h = new Date().getHours();
  const first = me?.first || String(me?.name || 'User').split(' ')[0];
  $('greet').textContent = (h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening') + ', ' + first;
  $('dt').textContent = ('MATI CITY / ' + new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })).toUpperCase();
}
let NOTES = [];
const nfd = t => t ? new Date(String(t).replace(' ', 'T')).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }) : '';
function badge(n) { const b = $('nbadge'); if (b) { b.hidden = !n; b.textContent = n > 9 ? '9+' : String(n); } }
function noteRow(x) {
  return `<div class="note ${x.is_read ? 'read' : 'unread'}" onclick="noteRead(${x.notification_id})"><span class="ndot"></span><div style="min-width:0"><b>${esc(x.notification_title)}</b><small>${esc(x.notification_message)}</small><em>${nfd(x.date_sent)}</em></div></div>`;
}
function renderNotes() {
  const el = $('nlist'); if (!el) return;
  el.innerHTML = NOTES.length ? NOTES.map(noteRow).join('') : `<div class="nempty">No notifications yet.</div>`;
}
async function notes() {
  NOTES = await api('notifications').catch(() => []);
  badge(NOTES.filter(x => !x.is_read).length);
  renderNotes();
}
function toggleNotes() {
  const p = $('npanel'), b = $('bellBtn');
  const open = p.hidden;
  p.hidden = !open;
  b.setAttribute('aria-expanded', String(open));
  if (open) notes();
}
function closeNotes() {
  const p = $('npanel'); if (!p || p.hidden) return;
  p.hidden = true;
  $('bellBtn').setAttribute('aria-expanded', 'false');
}
async function noteRead(id) {
  const x = NOTES.find(n => n.notification_id === id); if (!x || x.is_read) return;
  x.is_read = 1; badge(NOTES.filter(n => !n.is_read).length); renderNotes();
  await api('notifications/' + id + '/read', { method: 'PATCH', body: {} }).catch(() => { });
}
async function readAll() { await api('notifications/read-all', { method: 'POST', body: {} }).catch(() => { }); notes(); }
document.addEventListener('click', e => { if (e.target.isConnected && !e.target.closest('.notif-wrap')) closeNotes(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeNotes(); });

/* ============================ maps: Leaflet + OpenStreetMap (keyless) ============================ */
let mapDots = {}, routeLayers = {}, locBusy = false, locErr = '', locArea = '';
const metres = (a, b) => {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
function initMap(id) {
  const el = $(id); if (!el) return;
  if (!window.L) { el.innerHTML = '<div class="ph2">Map library unavailable. Check your internet connection.</div>'; return; }
  if (maps[id]) { setTimeout(() => maps[id].invalidateSize(), 40); return; }
  const m = L.map(el, { zoomControl: false }).setView(pos, 14);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(m);
  mapDots[id] = L.circleMarker(pos, { radius: 7, weight: 3, color: '#fff', fillColor: '#2f7f95', fillOpacity: 1 }).addTo(m);
  maps[id] = m;
  setTimeout(() => m.invalidateSize(), 60);
}
addEventListener('resize', () => Object.values(maps).forEach(m => m.invalidateSize()));
function locate() {
  const el = $('near');
  if (!navigator.geolocation) { near(); return; }
  if (locBusy) return;
  locBusy = true; locErr = '';
  store.set('locAsked', 1);
  if (el) el.innerHTML = nearAsk('Getting your location…', 'Allow location access when your browser asks.');
  navigator.geolocation.getCurrentPosition(onFix, onFail, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
}
function onFix(p) {
  locBusy = false; locErr = '';
  pos = { lat: p.coords.latitude, lng: p.coords.longitude };
  uloc = { ...pos, at: Date.now() };
  store.set('uloc', uloc);
  Object.values(maps).forEach(m => m.setView(pos, 16));
  Object.values(mapDots).forEach(d => d.setLatLng(pos));
  if (maps.map1) setTimeout(() => maps.map1.invalidateSize(), 60);
  near(); areaLabel();
}
function onFail(e) {
  locBusy = false;
  locErr = e && e.code === 1 ? 'denied' : e && e.code === 3 ? 'timeout' : 'error';
  near();
}
function drawRoute(id, geo) {
  const m = maps[id]; if (!m || !geo) return;
  if (routeLayers[id]) m.removeLayer(routeLayers[id]);
  routeLayers[id] = L.geoJSON(geo, { style: { color: '#2f7f95', weight: 5, opacity: .85 } }).addTo(m);
  const b = routeLayers[id].getBounds();
  if (b.isValid()) m.fitBounds(b, { padding: [26, 26] });
}
const opCache = new Map();
const capTag = s => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
function placeMeta(t) {
  const A = t.amenity, L = t.leisure, N = t.natural;
  if (t.highway === 'bus_stop' || t.public_transport === 'platform') return ['bus', 'Transit stop'];
  if (t.tourism) return ['star', capTag(t.tourism)];
  if (t.historic) return ['flag', 'Historic site'];
  if (A === 'place_of_worship') return ['pin', 'Place of worship'];
  if (A === 'marketplace') return ['pin', 'Market'];
  if (A === 'hospital') return ['plus', 'Hospital'];
  if (A === 'police') return ['shield', 'Police station'];
  if (A === 'townhall') return ['pin', 'City hall'];
  if (A === 'library') return ['pin', 'Library'];
  if (A === 'theatre' || A === 'cinema') return ['pin', capTag(A)];
  if (A === 'university' || A === 'college') return ['pin', 'School'];
  if (L) return [L === 'stadium' || L === 'sports_centre' ? 'flag' : 'pin', capTag(L)];
  if (N) return ['pin', N === 'water' ? 'Water feature' : capTag(N)];
  return ['pin', 'Place'];
}
function nearQuery(p, r) {
  const a = `(around:${r},${p.lat.toFixed(6)},${p.lng.toFixed(6)})`;
  const tags = [
    '["highway"="bus_stop"]',
    '["public_transport"="platform"]',
    '["tourism"~"^(attraction|museum|gallery|viewpoint|artwork|zoo|theme_park)$"]',
    '["historic"]',
    '["amenity"~"^(place_of_worship|marketplace|hospital|police|townhall|library|theatre|cinema|university|college)$"]',
    '["leisure"~"^(park|garden|playground|stadium|sports_centre)$"]',
    '["natural"~"^(beach|peak|bay|spring|water)$"]'
  ];
  return '(' + tags.map(t => `node${a}${t};`).join('') + tags.map(t => `way${a}${t};`).join('') + ');';
}
async function overpassNear(p) {
  const key = p.lat.toFixed(3) + ',' + p.lng.toFixed(3);
  const hit = opCache.get(key);
  if (hit?.promise) return hit.promise;
  if (hit && Date.now() - hit.at < 6e5) return hit.elements;
  const job = (async () => {
    const q = '[out:json][timeout:12];' + nearQuery(p, 900) + 'out center 60;';
    const urls = [
      'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
      'https://overpass-api.de/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter'
    ];
    let last;
    for (const u of urls) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 25000);
        const r = await fetch(u, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctrl.signal });
        clearTimeout(timer);
        if (!r.ok) throw new Error('Overpass ' + r.status);
        const j = await r.json();
        if (!Array.isArray(j.elements)) throw new Error('Overpass returned no elements');
        return j.elements;
      } catch (e) { last = e; }
    }
    throw last || new Error('Overpass unavailable');
  })();
  opCache.set(key, { promise: job });
  try {
    const els = await job;
    opCache.set(key, { at: Date.now(), elements: els });
    return els;
  } catch (e) {
    opCache.delete(key);
    throw e;
  }
}
function toPlace(e, p) {
  const t = e.tags || {}, name = t.name || t['name:en'];
  if (!name) return null;
  const lat = e.lat ?? e.center?.lat, lng = e.lon ?? e.center?.lon;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const [icon, label] = placeMeta(t);
  return { name, label, icon, d: metres(p, { lat, lng }) };
}
async function nearbyPlaces(p) {
  const els = await overpassNear(p);
  const seen = new Set(), list = [];
  els.map(e => toPlace(e, p)).filter(Boolean).sort((a, b) => a.d - b.d).forEach(x => {
    const k = x.name.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k); list.push(x);
  });
  return list.slice(0, 8);
}
const dist = d => d < 950 ? Math.max(10, Math.round(d / 10) * 10) + ' m' : (d / 1000).toFixed(1) + ' km';
const walk = d => Math.max(1, Math.round(d / 80));
const nearAsk = (t, s) => `<div class="card nearcta"><div class="stop">${ic('locate')} ${t}</div><div class="nearhint">${s}</div></div>`;
const nearRow = x => `<div class="land"><span class="lb">${ic(x.icon)}</span><div class="m"><b>${esc(x.name)}</b><small>${esc(x.label)}${x.d <= 1500 ? ' · ' + walk(x.d) + ' min walk' : ''}</small></div><em>${dist(x.d)}</em></div>`;
function nearGate() {
  if (locErr === 'denied') return `<div class="card nearcta"><div class="stop">${ic('no')} Location is blocked</div><div class="nearhint">Allow location for this site in your browser settings, then try again.</div><button class="mini" onclick="locate()">Try again</button></div>`;
  if (locErr) return `<div class="card nearcta"><div class="stop">${ic('locate')} Location is off</div><div class="nearhint">${locErr === 'timeout' ? 'Your device took too long to find you.' : 'We could not read your location.'} Retry to pinpoint yourself, or browse landmarks around the city center.</div><button class="mini" onclick="locate()">Turn on location</button></div>`;
  return '';
}
async function near() {
  const el = $('near'); if (!el) return;
  const tag = $('nearArea');
  if (locBusy) { el.innerHTML = nearAsk('Getting your location…', 'Allow location access when your browser asks.'); return; }
  if (!navigator.geolocation) {
    if (tag) tag.innerHTML = '<i class="dot"></i>Mati City center';
    await showNear(el, CFG.CENTER, 'Around Mati City center', `<div class="card nearcta"><div class="stop">${ic('no')} Location unavailable</div><div class="nearhint">This browser does not support location. Here are landmarks around Mati City center.</div></div>`);
    return;
  }
  if (!uloc && !locErr && navigator.permissions?.query) {
    try {
      const st = (await navigator.permissions.query({ name: 'geolocation' })).state;
      if (st === 'denied') locErr = 'denied';
      else if (st === 'granted') { locate(); return; }
    } catch { }
  }
  if (!uloc && !locErr && !store.get('locAsked', 0)) { locate(); return; }
  if (tag) tag.innerHTML = `<i class="dot"></i>${uloc && locArea ? esc(locArea) + ' · Live' : uloc ? 'Live nearby' : 'Mati City center'}`;
  if (uloc && !locArea) areaLabel();
  const fallback = !uloc;
  await showNear(el, fallback ? CFG.CENTER : pos, fallback ? 'Around Mati City center' : 'Nearest to you', nearGate());
}
async function showNear(el, p, label, gate) {
  const token = el._nt = (el._nt || 0) + 1;
  const live = () => el.isConnected && el._nt === token;
  el.innerHTML = gate + `<div class="card"><div class="stop">${ic('pin')} ${label} · searching…</div></div>`;
  let done = 0, anyOk = false, shownSrc = '';
  const paint = (list, src) => {
    if (!live() || !list.length) return;
    if (shownSrc === 'OpenStreetMap' || shownSrc === src) return;
    shownSrc = src;
    el.innerHTML = gate + `<div class="card"><div class="stop">${ic('pin')} ${label} · ${src}</div>${list.map(nearRow).join('')}</div>`;
  };
  const finish = (ok, list, src) => {
    done++;
    if (ok) anyOk = true;
    if (ok) paint(list, src);
    if (done < 2 || !live() || shownSrc) return;
    el.innerHTML = gate + `<div class="card">${anyOk
      ? 'Nothing is mapped within range yet. OpenStreetMap and Wikipedia have no landmarks here — use Plan to search for a destination.'
      : 'Nearby places are unavailable right now. Check your connection or try again soon.'}</div>`;
  };
  nearbyPlaces(p).then(l => finish(true, l, 'OpenStreetMap'), () => finish(false, [], ''));
  wikiNear(p).then(l => finish(true, l, 'Wikipedia'), () => finish(false, [], ''));
}
const wikiCache = new Map();
async function wikiNear(p) {
  const key = p.lat.toFixed(3) + ',' + p.lng.toFixed(3);
  if (wikiCache.has(key)) return wikiCache.get(key);
  const u = `https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${p.lat.toFixed(4)}%7C${p.lng.toFixed(4)}&gsradius=5000&gslimit=12&format=json&origin=*`;
  const j = await (await fetch(u, { headers: { Accept: 'application/json' } })).json();
  const list = (j.query?.geosearch || [])
    .filter(x => x.title !== 'Mati, Davao Oriental')
    .map(x => ({ name: x.title, label: 'Landmark', icon: 'star', d: x.dist }))
    .sort((a, b) => a.d - b.d).slice(0, 8);
  wikiCache.set(key, list);
  return list;
}
const areaCache = {};
async function areaLabel() {
  const key = pos.lat.toFixed(3) + ',' + pos.lng.toFixed(3);
  if (key in areaCache) { locArea = areaCache[key]; paintArea(); return; }
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&addressdetails=1&lat=${pos.lat}&lon=${pos.lng}`, { headers: { Accept: 'application/json' } });
    const j = await r.json(), a = j.address || {};
    areaCache[key] = a.suburb || a.neighbourhood || a.quarter || a.village || a.town || a.city_district || a.city || '';
  } catch { areaCache[key] = ''; }
  if (key === pos.lat.toFixed(3) + ',' + pos.lng.toFixed(3)) { locArea = areaCache[key]; paintArea(); }
}
function paintArea() {
  const el = $('nearArea'); if (!el) return;
  el.innerHTML = `<i class="dot"></i>${locArea ? esc(locArea) + ' · Live' : 'Live nearby'}`;
}
function swap() { [$('from').value, $('to').value] = [$('to').value, $('from').value]; }
async function geocode(q) {
  const u = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ph&q=${encodeURIComponent(q)}`;
  const j = await (await fetch(u, { headers: { Accept: 'application/json' } })).json();
  if (!j.length) throw new Error('Address not found: ' + q + '. Try a nearby landmark or street name.');
  const x = j[0];
  return { lat: +x.lat, lng: +x.lon, label: x.display_name.split(',').slice(0, 3).join(',') };
}
async function search() {
  const to = $('to').value.trim(), R = $('routes'); if (!to) return R.innerHTML = '<div class="c">Enter a destination.</div>';
  R.innerHTML = '<div class="c">Searching…</div>';
  try {
    const o = $('from').value.trim() ? await geocode($('from').value.trim()) : { ...pos, label: uloc ? 'Your location' : 'Mati City center' };
    const d = await geocode(to);
    const u = `https://router.project-osrm.org/route/v1/driving/${o.lng},${o.lat};${d.lng},${d.lat}?overview=full&geometries=geojson&alternatives=true&steps=true`;
    const j = await (await fetch(u, { headers: { Accept: 'application/json' } })).json();
    if (!j.routes?.length) throw new Error('No driving route found between those points.');
    window._res = j.routes.slice(0, 3).map(x => ({ ...x, _o: o, _d: d }));
    R.innerHTML = window._res.map((x, i) => `<div class="rt-card${i === 0 ? ' best' : ''}" onclick="pick(${i})"><div class="rt-top"><div><b class="rt-min">${Math.ceil(x.duration / 60)}<small>min</small></b>${i === 0 ? '<span class="chip ok">Fastest</span>' : ''}</div><span class="rt-km">${(x.distance / 1000).toFixed(1)} km</span></div><div class="rt-via">${ic('nav')}<span>by road · ${x.legs[0].steps.length} turns</span></div><div class="rt-go">View directions ${ic('right')}</div></div>`).join('');
    drawRoute('map2', window._res[0].geometry);
  } catch (e) { R.innerHTML = '<div class="c">' + esc(e.message) + '</div>'; }
}
function pick(i) {
  const x = window._res[i], l = x.legs[0];
  go('trip'); initMap('map3');
  setTimeout(() => drawRoute('map3', x.geometry), 80);
  $('tt').textContent = 'Trip guidance'; $('tsum').textContent = Math.ceil(x.duration / 60) + ' min · ' + (x.distance / 1000).toFixed(1) + ' km';
  $('steps').innerHTML = l.steps.slice(0, 25).map(s => `<div class="step"><i>${ic('nav')}</i><div>${esc(capTag(s.name || s.maneuver?.type || 'continue'))}<small>${esc(capTag(s.maneuver?.type || 'continue'))}</small></div><em>${s.distance ? Math.round(s.distance) + ' m' : ''}</em></div>`).join('') + `<div class="step"><i>${ic('flag')}</i><div>Arrive at ${esc(x._d.label || 'destination')}</div></div>`;
  $('nav').href = `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${x._o.lat},${x._o.lng};${x._d.lat},${x._d.lng}`;
}

/* ============================ shared UI: dialog + toast ============================ */
function dlg(html) {
  let o = $('dlg');
  if (!o) {
    o = document.createElement('div'); o.id = 'dlg'; o.className = 'dlg';
    o.innerHTML = '<div class="dlg-box" role="dialog" aria-modal="true"></div>';
    o.addEventListener('click', e => { if (e.target === o) closeDlg(); });
    document.body.appendChild(o);
  }
  o.firstChild.innerHTML = html; o.classList.add('on');
}
function closeDlg() { const o = $('dlg'); if (o) o.classList.remove('on'); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDlg(); });
let _tt;
function toast(msg, bad) {
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.classList.toggle('bad', !!bad); t.classList.add('on');
  clearTimeout(_tt); _tt = setTimeout(() => t.classList.remove('on'), 3200);
}
const clock = t => t ? new Date(t).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' }) : '-';
const dayLabel = t => {
  if (!t) return '-';
  const d = new Date(t), n = new Date(), s = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((s(d) - s(n)) / 864e5);
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
};

/* rider (driver) profile shown to commuters */
const RID = new Map();
const initial = s => String(s || '?').trim().charAt(0).toUpperCase();
const until = t => {
  const m = Math.round((new Date(t) - Date.now()) / 6e4);
  if (!Number.isFinite(m)) return '';
  if (m < -5) return 'Departed';
  if (m <= 5) return 'Departing now';
  if (m < 60) return 'in ' + m + ' min';
  if (m < 1440) return 'in ' + Math.round(m / 60) + ' h';
  return dayLabel(t);
};
function riderDlg(key) {
  const x = RID.get(key); if (!x) return;
  const rows = [
    ['bus', 'Vehicle', [x.vehicle_type, x.plate_number].filter(Boolean).join(' · ') || '—'],
    x.vehicle_registration_number ? ['ok', 'Registration no.', x.vehicle_registration_number] : null,
    x.operator_name ? ['user', 'Operator', x.operator_name] : null,
    x.assoc_name ? ['building', 'Association', x.assoc_name] : null,
    x.licence_valid != null ? ['id', 'Driver’s licence', x.licence_valid ? 'Valid' : 'Expired'] : null,
    x.driver_since ? ['calendar', 'With Mati City Transit since', fd(String(x.driver_since).replace(' ', 'T'))] : null
  ].filter(Boolean);
  const verified = x.driver_status === 'active' && x.licence_valid !== 0;
  const phone = x.driver_phone ? String(x.driver_phone).replace(/[^\d+]/g, '') : '';
  const book = key[0] === 't' && x.regular_fare != null;
  dlg(`<div class="dlg-h"><h3>Your rider</h3><button class="modal-x" onclick="closeDlg()" aria-label="Close">×</button></div>
  <div class="rd-hero"><div class="rd-av">${esc(initial(x.driver_name))}</div><div><b>${esc(x.driver_name || 'Rider')}</b><div class="rd-tags">${verified ? `<span class="chip ok">Verified rider</span>` : `<span class="chip mu">Unverified</span>`}${x.vehicle_registration_number ? '<span class="chip ok">Approved vehicle</span>' : ''}</div></div></div>
  <div class="stats rd-stats"><div class="stat"><b>${x.trips_done ?? 0}</b><small>Trips done</small></div><div class="stat"><b>${x.passenger_capacity ?? '—'}</b><small>Seats</small></div><div class="stat"><b>${esc(x.vehicle_type || '—')}</b><small>Vehicle</small></div></div>
  <div class="rd-list">${rows.map(r => `<div class="rd-row"><span class="rd-ic">${ic(r[0])}</span><span><small>${r[1]}</small><b>${esc(r[2])}</b></span></div>`).join('')}
    <div class="rd-row"><span class="rd-ic">${ic('phone')}</span><span><small>Contact</small><b>${phone ? esc(x.driver_phone) : 'Not provided'}</b></span></div></div>
  <div class="dlg-act">${phone ? `<a class="ghost call" href="tel:${esc(phone)}">${ic('phone')} Call</a>` : ''}${book ? `<button class="btn" onclick="closeDlg();bookTrip(${x.trip_id})">Book this trip</button>` : `<button class="btn" onclick="closeDlg()">Close</button>`}</div>`);
}
const cdBox = h => `<div class="cd2">${h}</div>`;
const cdEmpty = (icon, title, text, extra = '') => `<div class="cd2 emptystate">${ic(icon)}<div><b>${title}</b></div><div>${text}</div>${extra}</div>`;

/* ============================ commuter: book a trip ============================ */
let TVT = 'all';
const VT_CHIPS = [['all', 'All'], ['bao2', 'BAO2'], ['tricycle', 'Tricycle'], ['van', 'Van'], ['motorcycle', 'Motor Cycle']];
const vtKey = s => {
  const v = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (/^bao/.test(v)) return 'bao2';
  if (v.includes('motor') || v.includes('habal')) return 'motorcycle';
  if (v.includes('tricycle') || v === 'trike') return 'tricycle';
  if (v === 'van' || v.endsWith('van')) return 'van';
  return v;
};

/* ---- passenger location -> which routes operate here ---- */
let RLOC = null, RLOC_ST = 'idle', RMODE = 'near', RROUTES = [], RVIS = [];
const routeIn = (r, p) => r.area_lat == null || !p || metres(p, { lat: r.area_lat, lng: r.area_lng }) <= r.area_radius_m;
function getFix(force) {
  return new Promise(res => {
    if (!force && uloc && Date.now() - uloc.at < 6e5) return res({ lat: uloc.lat, lng: uloc.lng });
    if (!navigator.geolocation) { RLOC_ST = 'error'; return res(null); }
    navigator.geolocation.getCurrentPosition(
      p => { onFix(p); res({ lat: p.coords.latitude, lng: p.coords.longitude }); },
      e => { RLOC_ST = e && e.code === 1 ? 'denied' : 'error'; res(null); },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
  });
}
function locBar() {
  const bar = (cls, icon, t, s, btn) => `<div class="loc-bar ${cls}"><span class="lb-i">${ic(icon)}</span><div><b>${t}</b><small>${s}</small></div>${btn || ''}</div>`;
  const hidden = RROUTES.length - RVIS.length;
  if (RMODE === 'all') return bar('all', 'pin', 'Showing all areas', 'Trips from every route in Mati City.', `<button class="mini" onclick="rideNear()">Use my location</button>`);
  if (RLOC_ST === 'busy') return bar('', 'locate', 'Finding your location…', 'Allow location access if your browser asks.');
  if (RLOC) return bar('', 'locate', 'Trips near you', `${RVIS.length} route${RVIS.length === 1 ? ' serves' : 's serve'} your current location${hidden ? ' · ' + hidden + ' in other areas hidden' : ''}.`, `<button class="mini" onclick="rideAll()">Show all areas</button>`);
  return bar('warn', 'no', 'Location is off', (RLOC_ST === 'denied' ? 'Allow location for this site to see trips in your area.' : 'We could not read your location.') + ' Showing all areas for now.', `<button class="mini" onclick="rideNear(true)">Try again</button>`);
}
async function rideNear(force) {
  RMODE = 'near'; RLOC_ST = 'busy'; applyArea();
  RLOC = await getFix(force);
  if (RLOC) RLOC_ST = 'ok';
  if (RLOC_ST === 'busy') RLOC_ST = 'error';
  applyArea();
}
function rideAll() { RMODE = 'all'; applyArea(); }
function applyArea() {
  const s = $('rideRoute'); if (!s) return;
  RVIS = RMODE === 'all' || !RLOC ? RROUTES.slice() : RROUTES.filter(r => routeIn(r, RLOC));
  $('locbar').innerHTML = locBar();
  const keep = s.value, scoped = RMODE === 'near' && RLOC;
  s.innerHTML = `<option value="">${RVIS.length ? (scoped ? 'All routes near you' : 'All routes') : 'No routes in your area'}</option>` + RVIS.map(r => `<option value="${r.route_id}">${esc(r.route_name)}: ${esc(r.route_origin)} → ${esc(r.route_destination)}</option>`).join('');
  if (keep && RVIS.some(r => String(r.route_id) === keep)) s.value = keep;
  renderTrips();
}
async function ride() {
  const P = $('rpane'); let routes = [];
  try { routes = await api('routes'); } catch (e) { P.innerHTML = cdBox(esc(e.message)); return; }
  if (!routes.length) { P.innerHTML = cdEmpty('route', 'No routes yet', 'An administrator must add routes and fares first.'); return; }
  RROUTES = routes;
  P.innerHTML = `<div id="locbar"></div>
  <div class="cd2 rd-pick"><label for="rideRoute">Route</label><div class="sel"><span class="sel-i">${ic('route')}</span><select id="rideRoute" onchange="renderTrips()"></select></div></div>
  <div class="chips" id="vtchips" role="group" aria-label="Filter by vehicle type">${VT_CHIPS.map(([k, n]) => `<button data-v="${k}" onclick="vtPick('${k}')">${n}</button>`).join('')}</div>
  <div class="sec rd-sec"><h2>Current trips</h2><span id="rdcount"></span></div><div id="tripList" class="tlist"><div class="emptystate">Loading trips…</div></div>`;
  window._trips = null;
  const tripsP = api('trips').then(t => (window._trips = t), e => { window._trips = []; window._tripsErr = e.message; });
  if (RMODE === 'near' && !RLOC) { RLOC_ST = 'busy'; applyArea(); RLOC = await getFix(); if (RLOC) RLOC_ST = 'ok'; else if (RLOC_ST === 'busy') RLOC_ST = 'error'; }
  await tripsP;
  applyArea();
}
function vtPick(k) { TVT = k; renderTrips(); }
function renderTrips() {
  const el = $('tripList'); if (!el || window._trips == null) return;
  const sel = $('rideRoute') ? $('rideRoute').value : '', ids = new Set(RVIS.map(r => r.route_id));
  document.querySelectorAll('#vtchips button').forEach(b => b.classList.toggle('a', b.dataset.v === TVT));
  if (window._tripsErr && !window._trips.length) { el.innerHTML = cdBox(esc(window._tripsErr)); return; }
  if (!RVIS.length) { $('rdcount').textContent = ''; el.innerHTML = cdEmpty('pin', 'No routes in your area yet', 'None of our routes operate where you are right now.', `<button class="mini" style="margin:12px auto 0" onclick="rideAll()">Show all areas</button>`); return; }
  const scoped = window._trips.filter(t => ids.has(t.trip_route_id) && (!sel || String(t.trip_route_id) === sel)).sort((a, b) => new Date(a.departure_time) - new Date(b.departure_time));
  const list = scoped.filter(t => TVT === 'all' || vtKey(t.vehicle_type) === TVT);
  const label = (VT_CHIPS.find(c => c[0] === TVT) || [])[1];
  $('rdcount').textContent = list.length ? list.length + ' available' : '';
  if (!list.length) { el.innerHTML = cdEmpty('bus', 'No trips right now', scoped.length ? `No ${esc(label)} trips here. Try another vehicle type.` : (RMODE === 'near' && RLOC ? 'Nothing is scheduled on the routes near you yet. Check back soon.' : 'Nothing is scheduled yet. Check back soon.'), scoped.length ? `<button class="mini" style="margin:12px auto 0" onclick="vtPick('all')">Show all types</button>` : ''); return; }
  el.innerHTML = list.map(t => {
    RID.set('t' + t.trip_id, t);
    const has = t.regular_fare != null, low = t.available_seats <= 2;
    return `<article class="tcard">
      <div class="tc-vt"><i>${ic('bus')}</i><b>${esc(t.vehicle_type)}</b></div>
      <div class="tc-main"><div class="tc-route">${esc(t.route_origin)} <span>→</span> ${esc(t.route_destination)}</div>
        <button class="tc-rider" onclick="riderDlg('t${t.trip_id}')" aria-label="View rider ${esc(t.driver_name)}"><span class="av">${esc(initial(t.driver_name))}</span><span class="tc-rn"><b>${esc(t.driver_name)}</b><small>${esc(t.plate_number)}</small></span><span class="tc-rv">Rider info ${ic('right')}</span></button>
        <span class="chip ${low ? 'wa' : 'ok'}">${t.available_seats} seat${t.available_seats === 1 ? '' : 's'} left</span></div>
      <div class="tc-side">${has ? `<b>${php(t.regular_fare)}</b><small>${t.discounted_fare != null ? 'Discounted ' + php(t.discounted_fare) : 'per passenger'}</small>` : '<small>Fare not set</small>'}
        <button class="bk-btn" ${has ? '' : 'disabled'} onclick="bookTrip(${t.trip_id})">Book</button></div></article>`;
  }).join('');
}

let BK = null;
function bookHTML() {
  const t = BK.t, fare = BK.d && t.discounted_fare != null ? t.discounted_fare : t.regular_fare, total = fare * BK.n;
  return `<div class="dlg-h"><h3>Book a seat</h3><button class="modal-x" onclick="closeDlg()" aria-label="Close">×</button></div>
  <div class="bk-sum"><b>${esc(t.route_origin)} → ${esc(t.route_destination)}</b><small>${esc(t.vehicle_type)} · ${esc(t.plate_number)}</small><small class="bk-rider">${ic('user')} Rider: <b>${esc(t.driver_name)}</b> · <a href="#" onclick="riderDlg('t${t.trip_id}');return false">View profile</a></small></div>
  <div class="bk-row"><div><b>Passengers</b><small>${t.available_seats} seat${t.available_seats === 1 ? '' : 's'} available</small></div>
    <div class="stepper"><button onclick="bkStep(-1)" ${BK.n <= 1 ? 'disabled' : ''} aria-label="Fewer passengers">${ic('minus')}</button><output>${BK.n}</output><button onclick="bkStep(1)" ${BK.n >= t.available_seats ? 'disabled' : ''} aria-label="More passengers">${ic('plus')}</button></div></div>
  ${t.discounted_fare != null ? `<label class="bk-row bk-disc"><div><b>Discounted fare</b><small>Student, senior or PWD · ${php(t.discounted_fare)} each</small></div><span class="sw"><input type="checkbox" ${BK.d ? 'checked' : ''} onchange="bkDisc(this.checked)"><i></i></span></label>` : ''}
  <div class="bk-total"><span>${BK.n} × ${php(fare)}</span><b>${php(total)}</b></div>
  <div class="err" id="bkerr"></div>
  <div class="dlg-act"><button class="ghost" onclick="closeDlg()">Cancel</button><button class="btn" id="bkgo" onclick="bkConfirm()">Confirm booking</button></div>`;
}
function bookTrip(id) {
  const t = (window._trips || []).find(x => x.trip_id === id); if (!t) return;
  BK = { t, n: 1, d: false }; dlg(bookHTML());
}
function bkStep(d) { BK.n = Math.min(BK.t.available_seats, Math.max(1, BK.n + d)); dlg(bookHTML()); }
function bkDisc(on) { BK.d = !!on; dlg(bookHTML()); }
async function bkConfirm() {
  const b = $('bkgo'), E = $('bkerr'); b.disabled = true; b.textContent = 'Booking…'; E.textContent = '';
  try {
    const r = await api('bookings', { method: 'POST', body: { trip_id: BK.t.trip_id, passengers: BK.n, discount: BK.d } });
    dlg(`<div class="dlg-ok"><span class="okc">${ic('ok')}</span><h3>You’re booked!</h3><p>${BK.n} seat${BK.n === 1 ? '' : 's'} reserved · Total <b>${php(r.total_fare)}</b></p><button class="btn" onclick="closeDlg();go('tickets')">View my bookings</button><button class="ghost" onclick="closeDlg();loadTrips()">Done</button></div>`);
    BK = null;
  } catch (e) { E.textContent = e.message; b.disabled = false; b.textContent = 'Confirm booking'; }
}

/* ============================ commuter: my bookings ============================ */
const BST = { confirmed: ['ok', 'Confirmed'], cancelled: ['no', 'Cancelled'], completed: ['mu', 'Completed'] };
let BKD = [], BKTAB = 'active';
async function bookings() {
  const P = $('bklist');
  try { BKD = await api('bookings'); } catch (e) { P.innerHTML = cdBox(esc(e.message)); return; }
  renderBookings();
}
function bkTab(t) { BKTAB = t; renderBookings(); }
function bkCard(x) {
  const s = BST[x.booking_status] || ['mu', x.booking_status], n = x.number_of_passengers;
  RID.set('b' + x.booking_id, x);
  const foot = [x.plate_number, x.driver_name, x.driver_phone].filter(Boolean).map(esc).join(' · ');
  return `<article class="tk2 st-${s[0]}"><div class="tk2-main">
    <div class="tk2-head"><b>${esc(x.route_name)}</b><span class="chip ${s[0]}">${esc(s[1])}</span></div>
    <div class="tk2-path"><span><i class="pl-dot"></i>${esc(x.route_origin)}</span><span class="tk2-line"></span><span><i class="pl-pin"></i>${esc(x.route_destination)}</span></div>
    <div class="tk2-info"><span>${ic('clock')} ${ft(x.departure_time)}</span><span>${ic('users')} ${n} passenger${n === 1 ? '' : 's'}</span></div></div>
    <div class="tk2-stub"><small>Total fare</small><b>${php(x.total_fare)}</b>${x.booking_status === 'confirmed' ? `<button class="mini d" onclick="cancelBooking(${x.booking_id})">Cancel</button>` : ''}</div>
    ${foot ? `<div class="tk2-foot">${ic('bus')}<span>${foot}</span><button class="mini" onclick="riderDlg('b${x.booking_id}')">Rider info</button></div>` : ''}</article>`;
}
function renderBookings() {
  const P = $('bklist');
  if (!BKD.length) { P.innerHTML = cdEmpty('ticket', 'No bookings yet', 'Open the Ride tab to reserve your first seat.', `<button class="btn" style="max-width:220px;margin:14px auto 0" onclick="go('ride')">Book a ride</button>`); return; }
  const act = BKD.filter(x => x.booking_status === 'confirmed'), his = BKD.filter(x => x.booking_status !== 'confirmed'), list = BKTAB === 'active' ? act : his;
  P.innerHTML = `<div class="seg" role="tablist"><button class="${BKTAB === 'active' ? 'a' : ''}" onclick="bkTab('active')">Active <em>${act.length}</em></button><button class="${BKTAB === 'history' ? 'a' : ''}" onclick="bkTab('history')">History <em>${his.length}</em></button></div>`
    + (list.length ? `<div class="tlist">${list.map(bkCard).join('')}</div>` : cdEmpty('ticket', BKTAB === 'active' ? 'No active bookings' : 'No past bookings yet', BKTAB === 'active' ? 'Your confirmed seats will show up here.' : 'Cancelled and completed trips will appear here.'));
}
function cancelBooking(id) {
  dlg(`<div class="dlg-h"><h3>Cancel this booking?</h3><button class="modal-x" onclick="closeDlg()" aria-label="Close">×</button></div><p class="dlg-p">Your seats will be released for other commuters.</p><div class="err" id="cxerr"></div><div class="dlg-act"><button class="ghost" onclick="closeDlg()">Keep booking</button><button class="btn dng" id="cxgo" onclick="doCancel(${id})">Yes, cancel</button></div>`);
}
async function doCancel(id) {
  const b = $('cxgo'); b.disabled = true;
  try { await api('bookings/' + id + '/cancel', { method: 'POST', body: {} }); closeDlg(); toast('Booking cancelled'); bookings(); }
  catch (e) { $('cxerr').textContent = e.message; b.disabled = false; }
}

/* ============================ home: next ride card ============================ */
async function nextRide() {
  const el = $('nextride'); if (!el) return;
  let b = []; try { b = await api('bookings'); } catch { el.innerHTML = ''; return; }
  const up = b.filter(x => x.booking_status === 'confirmed' && new Date(x.departure_time) > Date.now() - 36e5)
    .sort((p, q) => new Date(p.departure_time) - new Date(q.departure_time))[0];
  if (!up) { el.innerHTML = `<div class="nr nr-empty"><div><b>No upcoming rides</b><small>Reserve a seat on a scheduled trip.</small></div><button class="mini" onclick="go('ride')">Book a ride</button></div>`; return; }
  RID.set('b' + up.booking_id, up);
  el.innerHTML = `<div class="nr"><div class="nr-h"><span>Your next ride</span><em>${esc(until(up.departure_time))}</em></div>
    <b class="nr-r">${esc(up.route_origin)} <i>→</i> ${esc(up.route_destination)}</b>
    <div class="nr-m"><span>${ic('clock')} ${esc(dayLabel(up.departure_time))}, ${esc(clock(up.departure_time))}</span><span>${ic('users')} ${up.number_of_passengers} passenger${up.number_of_passengers === 1 ? '' : 's'}</span></div>
    <button class="nr-rider" onclick="riderDlg('b${up.booking_id}')"><span class="av">${esc(initial(up.driver_name))}</span><span><b>${esc(up.driver_name)}</b><small>${esc(up.vehicle_type)} · ${esc(up.plate_number)}</small></span><span class="tc-rv">Rider info ${ic('right')}</span></button></div>`;
}

/* ============================ home: fare finder (tariff prices) ============================ */
let TAR = null; const FF = { from: '', to: '' };
async function fareFinder() {
  const el = $('fare'); if (!el) return;
  if (!TAR) {
    el.innerHTML = `<div class="ff-h"><span class="ff-i">${ic('ticket')}</span><div><b>Fare finder</b><small>Loading posted fares…</small></div></div>`;
    try { TAR = await api('tariffs'); } catch (e) { el.innerHTML = `<div class="ff-h"><span class="ff-i">${ic('ticket')}</span><div><b>Fare finder</b><small>${esc(e.message)}</small></div></div>`; return; }
  }
  paintFare();
}
function ffLinks(from) {
  const s = new Set();
  TAR.forEach(t => { if (t.route_origin === from) s.add(t.route_destination); if (t.route_destination === from) s.add(t.route_origin); });
  return [...s].sort();
}
function ffSet(k, v) { FF[k] = v; if (k === 'from') FF.to = ''; paintFare(); }
function ffSwap() { if (!FF.to) return; [FF.from, FF.to] = [FF.to, FF.from]; paintFare(); }
function paintFare() {
  const el = $('fare'); if (!el || !TAR) return;
  const head = `<div class="ff-h"><span class="ff-i">${ic('ticket')}</span><div><b>Fare finder</b><small>Posted tariff prices for your trip</small></div></div>`;
  if (!TAR.length) { el.innerHTML = head + `<div class="emptystate">No fares have been published yet.</div>`; return; }
  const points = [...new Set(TAR.flatMap(t => [t.route_origin, t.route_destination]))].sort();
  if (!points.includes(FF.from)) FF.from = points[0];
  const links = ffLinks(FF.from);
  if (!links.includes(FF.to)) FF.to = links[0] || '';
  const seen = new Set(), rows = TAR.filter(t => (t.route_origin === FF.from && t.route_destination === FF.to) || (t.route_origin === FF.to && t.route_destination === FF.from))
    .filter(t => !seen.has(t.vehicle_type) && seen.add(t.vehicle_type));
  const opt = (arr, cur) => arr.map(p => `<option${p === cur ? ' selected' : ''}>${esc(p)}</option>`).join('');
  el.innerHTML = head + `<div class="ff-f">
      <div class="ff-fld"><label for="ffFrom">From</label><div class="sel"><select id="ffFrom" onchange="ffSet('from',this.value)">${opt(points, FF.from)}</select></div></div>
      <button class="pl-swap" onclick="ffSwap()" aria-label="Swap from and to" ${FF.to ? '' : 'disabled'}>${ic('swap')}</button>
      <div class="ff-fld"><label for="ffTo">To</label><div class="sel"><select id="ffTo" onchange="ffSet('to',this.value)">${links.length ? opt(links, FF.to) : '<option>No linked place</option>'}</select></div></div></div>
    <div class="ff-res">${rows.length ? rows.map(t => `<div class="ff-row"><span class="ff-vt"><i>${ic('bus')}</i><b>${esc(t.vehicle_type)}</b></span><span class="ff-p"><b>${php(t.regular_fare)}</b><small>Discounted ${php(t.discounted_fare)}</small></span></div>`).join('') : `<div class="emptystate">No posted fare for this trip yet.</div>`}</div>
    <div class="ff-note">Per passenger · discounted fare is for students, seniors and PWD.</div>`;
}

/* ============================ account + complaints ============================ */
let AVAIL = [];
/* ============================ account: collapsible sections ============================ */
const ACOPEN = new Set();
const acd = (key, icon, title, sub, badge, body) => `<section class="acd${ACOPEN.has(key) ? ' open' : ''}" data-k="${key}">
  <button class="acd-h" onclick="acdTog('${key}')" aria-expanded="${ACOPEN.has(key)}" aria-controls="acd-${key}"><span class="acd-i">${ic(icon)}</span><span class="acd-t"><b>${title}</b><small>${sub}</small></span>${badge != null ? `<em class="acd-b">${badge}</em>` : ''}<span class="acd-c">${ic('chev')}</span></button>
  <div class="acd-body" id="acd-${key}"><div class="acd-in"><div class="acd-pad">${body}</div></div></div></section>`;
function acdTog(k, force) {
  const open = force != null ? force : !ACOPEN.has(k);
  open ? ACOPEN.add(k) : ACOPEN.delete(k);
  const s = document.querySelector(`.acd[data-k="${k}"]`); if (!s) return;
  s.classList.toggle('open', open); s.querySelector('.acd-h').setAttribute('aria-expanded', String(open));
}
async function acct() {
  const [cl, bk] = await Promise.all([api('complaints').catch(() => []), api('bookings').catch(() => [])]);
  $('acc').className = 'profile';
  $('acc').innerHTML = `<div class="av">${esc((me.name || 'U').trim().charAt(0))}</div><div><b>${esc(me.name)}</b><small>${esc(me.email)}</small></div><span class="rolechip">${esc(me.role || 'commuter')}</span><button class="pri" style="margin:16px 0 0;max-width:220px" onclick="logout()">Log out</button>`;
  const spent = bk.filter(b => b.booking_status !== 'cancelled').reduce((s, b) => s + (+b.total_fare || 0), 0);
  $('acstats').innerHTML = `<div class="stat"><b>${bk.length}</b><small>Bookings</small></div><div class="stat"><b>${php(spent)}</b><small>Total fares</small></div><div class="stat"><b>${cl.length}</b><small>Complaints</small></div>`;
  const seen = new Set(), drvOpts = [];
  bk.forEach(b => { if (b.driver_id && !seen.has(b.driver_id)) { seen.add(b.driver_id); drvOpts.push(`<option value="${b.driver_id}">${esc(b.driver_name)} · ${esc(b.plate_number)}</option>`); } });
  const kv = (i, k, v) => `<div class="rd-row"><span class="rd-ic">${ic(i)}</span><span><small>${k}</small><b>${esc(v || '—')}</b></span></div>`;
  const sel = (id, inner) => `<div class="sel"><select id="${id}">${inner}</select></div>`;
  const complaintList = cl.length ? cl.map(c => `<div class="cmt"><div class="ci">${ic('shield')}</div><div class="cm"><b>${esc(c.complaint_type)}</b><small>${esc(c.complaint_description || '')}</small><div class="meta"><span>${fd(c.complaint_date_submitted)}</span><span>·</span><span>Driver: ${c.driver_name ? esc(c.driver_name) : '—'}</span>${c.plate_number ? `<span>·</span><span>${esc(c.plate_number)}</span>` : ''}<span class="chip ${c.complaint_status === 'open' ? 'mu' : 'ok'}">${esc(c.complaint_status)}</span></div></div></div>`).join('') : `<div class="emptystate">${ic('ok')}<div>No complaints filed.</div></div>`;
  $('acct2').innerHTML =
    acd('me', 'user', 'Personal details', 'Your name, email and account type', null, kv('user', 'Full name', me.name) + kv('shield', 'Email', me.email) + kv('id', 'Account type', capTag(me.role || 'commuter')))
    + acd('new', 'edit', 'File a complaint', 'Report a problem with a rider or vehicle', null, `<div class="sub">Attach the rider if it was about a specific trip.</div>
      <label>Rider (optional)</label>${sel('cdrv', `<option value="">— No specific rider —</option>${drvOpts.join('')}`)}
      <label>Type</label>${sel('ct', '<option>Driver behavior</option><option>Overcharging</option><option>Reckless driving</option><option>Vehicle condition</option><option>Other</option>')}
      <label>Details</label><textarea id="cd" placeholder="Tell us what happened…"></textarea>
      <div class="err" id="ce"></div><button class="btn" onclick="fileComplaint()">SUBMIT COMPLAINT</button>`)
    + acd('drivers', 'bus', 'Available riders', 'Riders on upcoming scheduled trips', '…', '<div id="drvlist"><div class="emptystate">Loading riders…</div></div>')
    + acd('mine', 'ticket', 'My complaints', 'Track the status of your reports', cl.length, complaintList);
  loadDrivers();
}
async function loadDrivers() {
  const el = $('drvlist'); if (!el) return;
  const badge = document.querySelector('.acd[data-k="drivers"] .acd-b');
  let trips = [];
  try { trips = await api('trips'); } catch { el.innerHTML = `<div class="emptystate">Could not load riders right now.</div>`; if (badge) badge.textContent = '–'; return; }
  const seen = new Set(); AVAIL = [];
  trips.forEach(t => { if (!seen.has(t.driver_id)) { seen.add(t.driver_id); AVAIL.push(t); } });
  if (badge) badge.textContent = AVAIL.length;
  if (!AVAIL.length) { el.innerHTML = `<div class="emptystate">${ic('bus')}<div>No riders on scheduled trips yet.</div></div>`; return; }
  el.innerHTML = AVAIL.slice(0, 8).map(t => { RID.set('t' + t.trip_id, t); return `<div class="drv"><div class="av">${esc(initial(t.driver_name))}</div><div class="dm"><b>${esc(t.driver_name)}</b><small>${esc(t.route_name)} · departs ${ft(t.departure_time)}</small><small>${esc(t.plate_number)} · ${esc(t.vehicle_type)} · ${t.available_seats} seat${t.available_seats === 1 ? '' : 's'} left</small></div><div class="drv-a"><button class="mini" onclick="riderDlg('t${t.trip_id}')">Info</button><button class="mini d" onclick="prefillComplaint(${t.driver_id})">Report</button></div></div>`; }).join('');
}
function prefillComplaint(id) {
  acdTog('new', true);
  const sel = $('cdrv'); if (!sel) return;
  if (![...sel.options].some(o => o.value === String(id))) {
    const t = AVAIL.find(x => x.driver_id === id);
    if (t) sel.insertAdjacentHTML('beforeend', `<option value="${id}">${esc(t.driver_name)} · ${esc(t.plate_number)}</option>`);
  }
  sel.value = String(id);
  setTimeout(() => { $('cd').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('cd').focus({ preventScroll: true }); }, 320);
}

async function fileComplaint() {
  const E = $('ce'); E.textContent = '';
  try {
    const drv = $('cdrv').value;
    await api('complaints', { method: 'POST', body: { complaint_type: $('ct').value, complaint_description: $('cd').value.trim(), driver_id: drv ? +drv : null } });
    ACOPEN.add('mine'); $('cd').value = ''; acct(); toast('Complaint submitted. Thank you.');
  } catch (e) { E.textContent = e.message; }
}

/* ============================ driver portal ============================ */
const VS = { pending: ['mu', 'Under review'], approved: ['ok', 'Approved'], rejected: ['no', 'Needs changes'] };
const DOCS = [['d_or', 'Official Receipt (OR)'], ['d_cr', 'Certificate of Registration (CR)'], ['d_dl', 'Driver’s license'], ['d_fr', 'Franchise / CPC / MTOP'], ['d_ins', 'CTPL insurance'], ['d_em', 'Emission / PMVIC certificate'], ['d_ph', 'Vehicle photo']];
const VTYPES = ['BAO2', 'Tricycle', 'Van', 'Motor Cycle', 'Traditional jeepney', 'Modern jeepney (PUV)', 'UV Express', 'Mini-bus', 'Bus'];

function dash(t) {
  if (t) DTAB = t;
  if (me && $('dnm')) { $('dnm').textContent = me.name || 'Account'; $('dml').textContent = me.email || ''; $('dav').textContent = String(me.name || 'U').trim().charAt(0); }
  $('dtabs').innerHTML = [['home', 'route', 'Trips'], ['veh', 'bus', 'Vehicles'], ['hist', 'ticket', 'History'], ['profile', 'user', 'Profile']].map(x => `<button class="${x[0] === DTAB ? 'a' : ''}" onclick="dash('${x[0]}')"><i>${ic(x[1])}</i><span>${x[2]}</span></button>`).join('');
  if (DTAB === 'home') dhome(); else if (DTAB === 'veh') dveh(); else if (DTAB === 'hist') dhist(); else dprofile();
}
async function dprofile() {
  const P = $('dpane');
  let p = me || {};
  try {
    const state = await api('driver/state');
    DS = state;
    p = state.profile || p;
  } catch (e) { P.innerHTML = box(esc(e.message)); return; }
  const row = (icon, label, value) => `<div class="rd-row"><span class="rd-ic">${ic(icon)}</span><span><small>${label}</small><b>${esc(value || '—')}</b></span></div>`;
  P.innerHTML = `<div class="adm-top"><div><h1>My Profile</h1><small>View your driver account information</small></div></div>
    <div class="box"><div class="profile"><div class="av">${esc(String(p.name || 'D').trim().charAt(0))}</div><div><b>${esc(p.name || 'Driver')}</b><small>${esc(p.email || '')}</small></div><span class="rolechip">Driver</span></div>
      ${row('user','Full name',p.name)}${row('mail','Email address',p.email)}${row('phone','Contact number',p.phone)}${row('map-pin','Address',p.address)}${row('id','Driver licence number',p.licence)}${row('calendar','Licence expiry',p.licence_expiry)}${row('bus','Operator',p.operator_name)}${row('shield','Account status',p.status)}${row('clock','Date registered',p.created)}
      <button class="pri" style="margin:20px 0 0;max-width:240px" onclick="logout()">Log out</button>
    </div>`;
}
function tripButtons(t) {
  const b = [];
  if (t.trip_status === 'scheduled') b.push(`<button class="mini" onclick="setTrip(${t.trip_id},'ongoing')">Start trip</button>`);
  if (t.trip_status === 'ongoing') b.push(`<button class="mini" onclick="setTrip(${t.trip_id},'completed')">Complete</button>`);
  if (['scheduled', 'ongoing'].includes(t.trip_status)) b.push(`<button class="mini d" onclick="setTrip(${t.trip_id},'cancelled')">Cancel</button>`);
  return b.join('');
}
async function dhome() {
  const P = $('dpane');
  let s, routes = [];
  try { [s, routes] = await Promise.all([api('driver/state'), api('routes')]); } catch (e) { P.innerHTML = box(esc(e.message)); return; }
  DS = s;
  const approved = s.vehicles.filter(v => v.status === 'approved');
  const upcoming = s.trips.filter(t => ['scheduled', 'ongoing'].includes(t.trip_status));
  const opSt = s.operator ? s.operator.registration_status : '-';
  P.innerHTML = `<div class="adm-top"><div><h1>Trips</h1><small>Schedule your trips and keep them moving</small></div></div>
  <div class="op-hero"><div class="op-av">${esc(String(s.operator?.operator_name || me.name || 'O').trim().charAt(0))}</div><div class="op-t"><b>${esc(s.operator?.operator_name || me.name)}</b><small>Licence ${esc(s.driver?.driver_licence_number || 'not set')}</small></div><span class="rolechip">Operator ${esc(opSt)}</span></div>
  <div class="kpis"><div class="kpi"><i>${ic('route')}</i><small>Upcoming trips</small><b>${upcoming.length}</b></div><div class="kpi"><i>${ic('ticket')}</i><small>Bookings</small><b>${s.bookings.length}</b></div><div class="kpi"><i>${ic('bus')}</i><small>Vehicles</small><b>${s.vehicles.length}</b><em>${approved.length} approved</em></div></div>
  <div class="box"><h3>Schedule a trip</h3>${approved.length && routes.length ? `<div class="fg"><div><label>Route</label><select id="tr_route">${routes.map(r => `<option value="${r.route_id}">${esc(r.route_name)}</option>`).join('')}</select></div><div><label>Vehicle</label><select id="tr_veh">${approved.map(v => `<option value="${v.id}">${esc(v.plate)} · ${esc(v.vtype)}</option>`).join('')}</select></div><div><label>Departure</label><input id="tr_dep" type="datetime-local"></div><div><label>Arrival (optional)</label><input id="tr_arr" type="datetime-local"></div><div><label>Seats</label><input id="tr_seats" type="number" min="1" value="${approved[0].capacity}"></div></div><div class="err" id="tr_e"></div><button class="btn" onclick="addTrip()">SCHEDULE TRIP</button>` : empty('You need an approved vehicle before scheduling trips.')}</div>
  <div class="box"><h3>Upcoming trips</h3>${upcoming.length ? upcoming.map(t => `<div class="tr2 ${esc(t.trip_status)}"><div class="tr2-i">${ic('route')}</div><div class="tr2-m"><div class="row"><b>${esc(t.route_name)}</b><span class="chip ${t.trip_status === 'ongoing' ? 'ok' : 'mu'}">${esc(t.trip_status)}</span></div><small>${ft(t.departure_time)} · ${esc(t.vehicle_type)} ${esc(t.plate_number)}</small><div class="tr2-s"><span>${ic('users')} ${t.passengers} booked</span><span>${ic('bus')} ${t.available_seats} seats left</span></div><div>${tripButtons(t)}</div></div></div>`).join('') : empty('No upcoming trips.')}</div>
  <div class="box"><h3>Bookings on my trips</h3>${s.bookings.length ? `<table>${thead(['Date', 'Commuter', 'Route', 'Pax', 'Total', 'Status'])}${s.bookings.slice(0, 20).map(b => `<tr><td>${fd(b.booking_date)}</td><td>${esc(b.commuter_firstname + ' ' + b.commuter_lastname)}</td><td>${esc(b.route_name)}</td><td>${b.number_of_passengers}</td><td>${php(b.total_fare)}</td><td><span class="chip ${b.booking_status === 'confirmed' ? 'ok' : 'mu'}">${esc(b.booking_status)}</span></td></tr>`).join('')}</table>` : empty('No bookings yet.')}</div>`;
}
async function addTrip() {
  const E = $('tr_e'); E.textContent = '';
  const dep = $('tr_dep').value, arr = $('tr_arr').value;
  if (!dep) return E.textContent = 'Choose a departure time.';
  try { await api('trips', { method: 'POST', body: { route_id: +$('tr_route').value, vehicle_id: +$('tr_veh').value, departure_time: dep, arrival_time: arr || null, available_seats: +$('tr_seats').value } }); toast('Trip scheduled'); dhome(); }
  catch (e) { E.textContent = e.message; }
}
async function setTrip(id, st) { try { await api('trips/' + id + '/status', { method: 'PATCH', body: { status: st } }); dhome(); } catch (e) { toast(e.message, true); } }
async function dhist() {
  const P = $('dpane'); let t = [];
  try { t = await api('driver/trips'); } catch (e) { P.innerHTML = box(esc(e.message)); return; }
  P.innerHTML = `<div class="adm-top"><div><h1>History</h1><small>Every trip you have scheduled</small></div></div><div class="box"><h3>Trip history</h3>${t.length ? `<table>${thead(['Departure', 'Route', 'Vehicle', 'Bookings', 'Status'])}${t.map(x => `<tr><td>${ft(x.departure_time)}</td><td>${esc(x.route_name)}</td><td>${esc(x.plate_number)}</td><td>${x.bookings}</td><td><span class="chip ${x.trip_status === 'completed' ? 'ok' : x.trip_status === 'cancelled' ? 'no' : 'mu'}">${esc(x.trip_status)}</span></td></tr>`).join('')}</table>` : empty('No trips yet.')}</div>`;
}

async function dveh() {
  const P = $('dpane'); let v = [];
  try { v = await api('vehicles'); } catch (e) { P.innerHTML = box(esc(e.message)); return; }
  DS.vehicles = v;
  P.innerHTML = `<div class="adm-top"><div><h1>My vehicles</h1><small>Register and renew your vehicles</small></div><button class="btn" style="width:auto;margin:0;padding:0 20px" onclick="vform()">${ic('plus')} Register vehicle</button></div>` + (v.map(x => { const s = VS[x.status] || ['mu', x.status]; return `<div class="vc2"><div class="vc2-i">${ic('bus')}</div><div class="vc2-m"><div class="row"><b>${esc(x.plate)}</b><span class="chip ${s[0]}">${s[1]}</span></div><small>${esc(x.vtype)} · ${x.capacity} seat${x.capacity === 1 ? '' : 's'}</small>${x.regno ? `<div class="vc2-r">${ic('ok')} Registration no. <b>${esc(x.regno)}</b></div>` : ''}<button class="mini" onclick="vform(${x.id})">${x.status === 'rejected' ? 'Fix & resubmit' : 'Edit / renew'}</button></div></div>`; }).join('') || box('No vehicles registered yet. Press “Register vehicle” to begin.'));
}
function vform(id) {
  const v = id ? DS.vehicles.find(x => x.id === id) : null, d = v || {};
  $('dpane').innerHTML = `<div class="adm-top"><h1>${v ? 'Edit' : 'Register'} vehicle</h1><button class="lnk" onclick="dash('veh')">Cancel</button></div>
  <div class="box"><h3>Vehicle</h3><div class="fg"><div><label>Vehicle type *</label><select id="v_type">${VTYPES.map(t => `<option${d.vtype === t ? ' selected' : ''}>${t}</option>`).join('')}</select></div><div><label>Plate number *</label><input id="v_plate" value="${esc(d.plate || '')}"></div><div><label>Passenger capacity *</label><input id="v_cap" type="number" min="1" max="80" value="${d.capacity || ''}"></div>${me.role === 'driver' ? `<div><label>Driver’s licence no.</label><input id="v_lic" value="${esc(me.licence || '')}"></div><div><label>Licence expiry</label><input id="v_licx" type="date" value="${esc(me.licence_expiry || '')}"></div>` : ''}</div></div>
  <div class="box"><h3>Documents <small style="font-weight:400;color:var(--mut)">(photo or PDF, PDFs up to 1 MB)</small></h3><div class="fg">${DOCS.map(([k, l]) => `<div><label>${l}${v ? '' : ' *'}</label><input type="file" id="${k}" accept="image/*,.pdf">${v?.docs?.includes(k) ? '<small style="color:var(--green)">On file. Choose a new file to replace.</small>' : ''}</div>`).join('')}</div></div>
  <label style="font-weight:400"><input type="checkbox" id="v_ok"> I declare that the details above are true.</label><div class="err" id="v_e"></div><button class="btn" onclick="vsave(${id || 0})">${v ? 'RESUBMIT FOR REVIEW' : 'SUBMIT REGISTRATION'}</button>`;
  scrollTo(0, 0);
}
const readDoc = f => new Promise((res, rej) => {
  const r = new FileReader(); r.onerror = () => rej(new Error('Could not read ' + f.name)); r.onload = () => {
    if (!f.type.startsWith('image/')) { if (f.type !== 'application/pdf') return rej(new Error(f.name + ': use a photo or PDF.')); if (f.size > 1e6) return rej(new Error(f.name + ': PDF must be under 1 MB.')); return res({ name: f.name, data: r.result }); }
    const im = new Image(); im.onload = () => { const s = Math.min(1, 1400 / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * s); c.height = Math.round(im.height * s); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); res({ name: f.name, data: c.toDataURL('image/jpeg', .72) }); }; im.onerror = () => rej(new Error(f.name + ' is not a valid image.')); im.src = r.result;
  }; r.readAsDataURL(f);
});
async function vsave(id) {
  const E = $('v_e'); E.textContent = '';
  const body = { vehicle_type: $('v_type').value, plate_number: $('v_plate').value, passenger_capacity: +$('v_cap').value, docs: {} };
  if ($('v_lic')) body.driver_licence_number = $('v_lic').value;
  if ($('v_licx')) body.driver_licence_expiration = $('v_licx').value;
  for (const [k] of DOCS) { const f = $(k).files[0]; if (f) try { body.docs[k] = await readDoc(f); } catch (e) { return E.textContent = e.message; } }
  if (!id && DOCS.some(([k]) => !body.docs[k])) return E.textContent = 'Please attach all 7 documents.';
  if (!$('v_ok').checked) return E.textContent = 'Please tick the declaration.';
  try { await api(id ? 'vehicles/' + id : 'vehicles', { method: id ? 'PUT' : 'POST', body }); DTAB = 'veh'; dash('veh'); } catch (e) { E.textContent = e.message; }
}
async function viewDoc(id, k) { try { const r = await api('vehicles/' + id + '/doc/' + k), b = await (await fetch(r.data)).blob(); window.open(URL.createObjectURL(b)); } catch (e) { toast(e.message, true); } }

/* ============================ admin portal ============================ */
const ASUB = { over: 'How the system is doing at a glance', users: 'Everyone who has an account', veh: 'Review vehicle registrations and documents', routes: 'Routes, service areas and fares', ops: 'Associations and operators', trips: 'Every scheduled and past trip', comp: 'Complaints from commuters', notif: 'Send a message to your users', staff: 'Administrators and invitations', profile: 'View your administrator account information' };
const AT = [['over', 'chart', 'Overview'], ['users', 'users', 'Users'], ['veh', 'bus', 'Vehicles'], ['routes', 'route', 'Routes & fares'], ['ops', 'shield', 'Associations'], ['trips', 'clock', 'Trips'], ['comp', 'flag', 'Complaints'], ['notif', 'bell', 'Notifications'], ['staff', 'users', 'Staff'], ['profile', 'user', 'Profile']];
async function adm(tab) {
  if (tab) ATAB = tab;
  $('ame').textContent = me.name;
  $('atitle').textContent = (AT.find(t => t[0] === ATAB) || AT[0])[2];
  $('asub').textContent = ASUB[ATAB] || '';
  if ($('anm')) { $('anm').textContent = me.name || 'Administrator'; $('aml').textContent = me.email || ''; $('aav').textContent = String(me.name || 'A').trim().charAt(0); }
  $('atabs').innerHTML = AT.map(t => `<button class="${t[0] === ATAB ? 'a' : ''}" onclick="adm('${t[0]}')"><i>${ic(t[1])}</i><span>${t[2]}</span></button>`).join('');
  const P = $('apane');
  try {
    if (ATAB === 'over') return aover(P);
    if (ATAB === 'users') return ausers(P);
    if (ATAB === 'veh') return aveh(P);
    if (ATAB === 'routes') return aroutes(P);
    if (ATAB === 'ops') return aops(P);
    if (ATAB === 'trips') return atrips(P);
    if (ATAB === 'comp') return acomps(P);
    if (ATAB === 'notif') return anotif(P);
    if (ATAB === 'staff') return astaff(P);
    if (ATAB === 'profile') return aprofile(P);
  } catch (e) { P.innerHTML = box(esc(e.message)); }
}
function aprofile(P) {
  const row = (icon, label, value) => `<div class="rd-row"><span class="rd-ic">${ic(icon)}</span><span><small>${label}</small><b>${esc(value || '—')}</b></span></div>`;
  P.innerHTML = `<div class="box"><div class="profile"><div class="av">${esc(String(me.name || 'A').trim().charAt(0))}</div><div><b>${esc(me.name || 'Administrator')}</b><small>${esc(me.email || '')}</small></div><span class="rolechip">Administrator</span></div>
    ${row('user','Full name',me.name)}${row('id','Admin name',me.admin_name)}${row('mail','Email address',me.email)}${row('shield','Account status',me.status)}${row('clock','Date registered',me.created)}
    <button class="pri" style="margin:20px 0 0;max-width:240px" onclick="logout()">Log out</button>
  </div>`;
}
async function aover(P) {
  const [o] = await Promise.all([api('admin/overview')]);
  const k = o.kpi, mx = Math.max(1, ...o.daily.map(d => d.rev));
  const bars = o.daily.map((d, i) => { const h = Math.round(d.rev / mx * 110), x = i * 52; return `<rect x="${x + 8}" y="${134 - h}" width="36" height="${Math.max(h, 3)}" rx="8"/><text x="${x + 26}" y="154" text-anchor="middle">${d.d.slice(5)}</text><text x="${x + 26}" y="${128 - h}" text-anchor="middle" class="v">${d.rev ? '₱' + d.rev : ''}</text>`; }).join('');
  P.innerHTML = `<div class="kpis"><div class="kpi"><i>${ic('chart')}</i><small>Revenue</small><b>${php(k.revenue)}</b><em>${php(k.today)} today</em></div><div class="kpi"><i>${ic('ticket')}</i><small>Bookings</small><b>${k.bookings}</b><em>${k.trips} trips</em></div><div class="kpi"><i>${ic('users')}</i><small>Commuters</small><b>${k.commuters}</b></div><div class="kpi"><i>${ic('bus')}</i><small>Drivers / operators</small><b>${k.drivers} / ${k.operators}</b></div></div>
  <div class="grid2"><div class="box"><h3>Revenue, last 7 days</h3><svg viewBox="0 0 372 164" class="chart">${bars}</svg></div><div class="box"><h3>Snapshot</h3><div class="row" style="padding:6px 0"><span>Active routes</span><b>${k.routes}</b></div><div class="row" style="padding:6px 0"><span>Vehicles</span><b>${k.vehicles}</b></div><div class="row" style="padding:6px 0"><span>Pending vehicle reviews</span><b>${k.pendingVehicles}</b></div><div class="row" style="padding:6px 0"><span>Open complaints</span><b>${k.openComplaints}</b></div></div></div>
  <div class="box"><h3>Recent bookings</h3>${o.recent.length ? `<table>${thead(['Date', 'Commuter', 'Route', 'Total', 'Status'])}${o.recent.map(r => `<tr><td>${fd(r.booking_date)}</td><td>${esc(r.commuter)}</td><td>${esc(r.route_name)}</td><td>${php(r.total_fare)}</td><td><span class="chip ${r.booking_status === 'confirmed' ? 'ok' : 'mu'}">${esc(r.booking_status)}</span></td></tr>`).join('')}</table>` : empty('No bookings yet.')}</div>`;
}
async function ausers(P) { AU = (await api('admin/users')).users; P.innerHTML = `<div class="box"><input id="uq" placeholder="Search by name or email" oninput="ufilter()"><table id="ut"></table></div>`; ufilter(); }
function ufilter() {
  const q = ($('uq')?.value || '').toLowerCase();
  $('ut').innerHTML = thead(['Name', 'Role', 'Email', 'Joined', 'Bookings', 'Status', '']) + AU.filter(u => (u.name + u.email).toLowerCase().includes(q)).map(u => `<tr><td>${esc(u.name)}</td><td>${esc(u.role)}</td><td>${esc(u.email)}</td><td>${fd(u.created)}</td><td>${u.bookings}</td><td><span class="chip ${u.status === 'active' ? 'ok' : 'no'}">${esc(u.status)}</span></td><td>${u.id === me.id ? '<span class="chip mu">You</span>' : `<button class="mini" onclick="tgl(${u.id})">${u.status === 'active' ? 'Suspend' : 'Reactivate'}</button><button class="mini d" onclick="delU(${u.id})">Delete</button>`}</td></tr>`).join('') || `<tr><td colspan="7">No users.</td></tr>`;
}
async function tgl(id) { await api('admin/users/' + id + '/toggle', { method: 'POST' }).catch(e => toast(e.message, true)); adm('users'); }
function delU(id) {
  dlg(`<div class="dlg-h"><h3>Delete this account?</h3><button class="modal-x" onclick="closeDlg()" aria-label="Close">×</button></div><p class="dlg-p">This permanently removes the account and cannot be undone.</p><div class="dlg-act"><button class="ghost" onclick="closeDlg()">Keep account</button><button class="btn dng" onclick="doDelU(${id})">Yes, delete</button></div>`);
}
async function doDelU(id) { closeDlg(); await api('admin/users/' + id, { method: 'DELETE' }).catch(e => toast(e.message, true)); toast('Account deleted'); adm('users'); }

async function aveh(P) {
  AV = await api('admin/vehicles');
  P.innerHTML = `<div class="box"><div class="row"><h3>Vehicle registrations</h3><span class="chip mu">${AV.filter(x => x.status === 'pending').length} awaiting review</span></div><table>${thead(['Plate', 'Type', 'Owner', 'Capacity', 'Status', ''])}${AV.map(x => { const s = VS[x.status] || ['mu', x.status]; return `<tr><td>${esc(x.plate)}</td><td>${esc(x.vtype)}</td><td>${esc(x.owner)}</td><td>${x.capacity}</td><td><span class="chip ${s[0]}">${s[1]}</span></td><td><button class="mini" onclick="vrev(${x.id})">Review</button></td></tr>`; }).join('') || '<tr><td colspan="6">No vehicles.</td></tr>'}</table></div>`;
}
function vrev(id) {
  const x = AV.find(v => v.id === id), s = VS[x.status] || ['mu', x.status];
  $('apane').innerHTML = `<div class="adm-top"><h1>${esc(x.plate)}</h1><button class="lnk" onclick="adm('veh')">‹ Back</button></div>
  <div class="box"><div class="row"><h3>${esc(x.owner)} · ${esc(x.phone || '')} · ${esc(x.email || '')}</h3><span class="chip ${s[0]}">${s[1]}</span></div><div style="font-size:13px;color:var(--mut);margin-top:6px">${esc(x.vtype)} · ${x.capacity} seats · operator ${esc(x.operator_status || '-')}</div>${x.regno ? `<div style="font-size:13px;margin-top:6px">Registration no. <b>${esc(x.regno)}</b></div>` : ''}</div>
  <div class="box"><h3>Documents</h3>${DOCS.map(([k, l]) => x.docs.includes(k) ? `<button class="mini" onclick="viewDoc(${x.id},'${k}')">${l}</button>` : `<span class="chip no">${l} missing</span>`).join(' ')}</div>
  <div class="box"><h3>Decision</h3><textarea id="vrm" placeholder="Remarks (optional)"></textarea><div style="margin-top:12px"><button class="mini" onclick="vdec(${x.id},'approved')">Approve</button><button class="mini d" onclick="vdec(${x.id},'rejected')">Reject</button></div></div>`;
  scrollTo(0, 0);
}
async function vdec(id, st) { try { await api('admin/vehicles/' + id + '/review', { method: 'POST', body: { status: st, remarks: $('vrm').value } }); adm('veh'); } catch (e) { toast(e.message, true); } }

async function aroutes(P) {
  [ART, ATA] = await Promise.all([api('admin/routes'), api('admin/tariffs')]);
  const today = new Date().toISOString().slice(0, 10);
  P.innerHTML = `<div class="grid2"><div class="box"><h3>Add route</h3><div class="fg"><div><label>Route name</label><input id="r_n" placeholder="e.g. City Proper - Dahican"></div><div><label>Origin</label><input id="r_o" placeholder="Origin"></div><div><label>Destination</label><input id="r_d" placeholder="Destination"></div><div><label>Description</label><input id="r_x" placeholder="Optional"></div></div><div class="sub" style="color:var(--mut);font-size:12.5px;margin:14px 0 2px"><b>Service area (optional)</b> · passengers only see this route while they are inside it. Leave blank for city-wide.</div><div class="fg"><div><label>Latitude</label><input id="r_lat" type="number" step="any" placeholder="6.9553"></div><div><label>Longitude</label><input id="r_lng" type="number" step="any" placeholder="126.2167"></div><div><label>Radius (km)</label><input id="r_rad" type="number" step="0.1" min="0.1" value="3"></div></div><button class="ghost" type="button" style="margin:10px 0" onclick="fillHere('r_lat','r_lng')">Use my current location</button><button class="btn" onclick="addRoute()">ADD ROUTE</button><div class="err" id="r_e"></div></div>
  <div class="box"><h3>Add fare (tariff)</h3><div class="fg"><div><label>Route</label><select id="t_r">${ART.map(r => `<option value="${r.route_id}">${esc(r.route_name)}</option>`).join('')}</select></div><div><label>Vehicle type</label><select id="t_v">${VTYPES.map(t => `<option>${t}</option>`).join('')}</select></div><div><label>Regular fare</label><input id="t_reg" type="number" min="0" value="12"></div><div><label>Discounted fare</label><input id="t_dis" type="number" min="0" value="10"></div><div><label>Effective date</label><input id="t_eff" type="date" value="${today}"></div><div><label>Expiration (optional)</label><input id="t_exp" type="date"></div></div><button class="btn" onclick="addTariff()">ADD FARE</button><div class="err" id="t_e"></div></div></div>
  <div class="box"><h3>Routes</h3>${ART.length ? `<table>${thead(['Name', 'Origin → Destination', 'Service area', 'Status', ''])}${ART.map(r => `<tr><td>${esc(r.route_name)}</td><td>${esc(r.route_origin)} → ${esc(r.route_destination)}</td><td>${r.area_lat != null ? esc(r.area_lat.toFixed(4) + ', ' + r.area_lng.toFixed(4) + ' · ' + (r.area_radius_m / 1000) + ' km') : 'City-wide'}</td><td><span class="chip ${r.route_status === 'active' ? 'ok' : 'mu'}">${esc(r.route_status)}</span></td><td><button class="mini" onclick="routeArea(${r.route_id})">Set area</button></td></tr>`).join('')}</table>` : empty('No routes yet.')}</div>
  <div class="box"><h3>Fares</h3>${ATA.length ? `<table>${thead(['Route', 'Vehicle', 'Regular', 'Discounted', 'Effective', 'Status'])}${ATA.map(t => `<tr><td>${esc(t.route_name)}</td><td>${esc(t.vehicle_type)}</td><td>${php(t.regular_fare)}</td><td>${php(t.discounted_fare)}</td><td>${fd(t.effective_date)}</td><td><span class="chip ${t.tariff_status === 'active' ? 'ok' : 'mu'}">${esc(t.tariff_status)}</span></td></tr>`).join('')}</table>` : empty('No fares yet.')}</div>`;
}
async function addRoute() { const E = $('r_e'); E.textContent = ''; try { await api('admin/routes', { method: 'POST', body: { route_name: $('r_n').value, route_origin: $('r_o').value, route_destination: $('r_d').value, route_description: $('r_x').value, area_lat: $('r_lat').value, area_lng: $('r_lng').value, area_radius_km: $('r_rad').value } }); aroutes($('apane')); } catch (e) { E.textContent = e.message; } }
async function addTariff() { const E = $('t_e'); E.textContent = ''; try { await api('admin/tariffs', { method: 'POST', body: { tariff_route_id: +$('t_r').value, vehicle_type: $('t_v').value, regular_fare: +$('t_reg').value, discounted_fare: +$('t_dis').value, effective_date: $('t_eff').value, expiration_date: $('t_exp').value || null } }); aroutes($('apane')); } catch (e) { E.textContent = e.message; } }

async function aops(P) {
  const [a, o] = await Promise.all([api('admin/associations'), api('admin/operators')]);
  P.innerHTML = `<div class="grid2"><div class="box"><h3>Add association</h3><div class="fg"><div><label>Name</label><input id="a_n" placeholder="TODA / cooperative"></div><div><label>Number</label><input id="a_num"></div><div><label>Address</label><input id="a_addr"></div></div><button class="btn" onclick="addAssoc()">ADD ASSOCIATION</button><div class="err" id="a_e"></div></div>
  <div class="box"><h3>Associations</h3>${a.length ? `<table>${thead(['Name', 'Number', 'Address', 'Status'])}${a.map(x => `<tr><td>${esc(x.assoc_name)}</td><td>${esc(x.assoc_number || '-')}</td><td>${esc(x.assoc_address || '-')}</td><td><span class="chip ${x.registration_status === 'active' ? 'ok' : 'mu'}">${esc(x.registration_status)}</span></td></tr>`).join('')}</table>` : empty('No associations.')}</div></div>
  <div class="box"><h3>Operators</h3>${o.length ? `<table>${thead(['Operator', 'Association', 'Vehicles', 'Drivers', 'Status', ''])}${o.map(x => `<tr><td>${esc(x.operator_name)}<br><small>${esc(x.user_email)}</small></td><td>${esc(x.assoc_name || '-')}</td><td>${x.vehicles}</td><td>${x.drivers}</td><td><span class="chip ${x.registration_status === 'approved' ? 'ok' : x.registration_status === 'rejected' ? 'no' : 'mu'}">${esc(x.registration_status)}</span></td><td><button class="mini" onclick="opSet(${x.operator_id},'approved')">Approve</button><button class="mini d" onclick="opSet(${x.operator_id},'suspended')">Suspend</button></td></tr>`).join('')}</table>` : empty('No operators.')}</div>`;
}
async function addAssoc() { const E = $('a_e'); E.textContent = ''; try { await api('admin/associations', { method: 'POST', body: { assoc_name: $('a_n').value, assoc_number: $('a_num').value, assoc_address: $('a_addr').value } }); aops($('apane')); } catch (e) { E.textContent = e.message; } }
async function opSet(id, st) { await api('admin/operators/' + id, { method: 'PATCH', body: { registration_status: st } }).catch(e => toast(e.message, true)); adm('ops'); }

async function atrips(P) {
  const t = await api('admin/trips');
  P.innerHTML = `<div class="box"><h3>All trips</h3>${t.length ? `<table>${thead(['Departure', 'Route', 'Vehicle', 'Driver', 'Bookings', 'Status'])}${t.map(x => `<tr><td>${ft(x.departure_time)}</td><td>${esc(x.route_name)}</td><td>${esc(x.plate_number)}</td><td>${esc(x.driver_name)}</td><td>${x.bookings}</td><td><span class="chip ${x.trip_status === 'completed' ? 'ok' : x.trip_status === 'cancelled' ? 'no' : 'mu'}">${esc(x.trip_status)}</span></td></tr>`).join('')}</table>` : empty('No trips scheduled.')}</div>`;
}
async function acomps(P) {
  const c = await api('admin/complaints');
  P.innerHTML = `<div class="box"><h3>Complaints</h3>${c.length ? `<table>${thead(['Date', 'Commuter', 'Driver', 'Vehicle', 'Type', 'Status', ''])}${c.map(x => `<tr><td>${fd(x.complaint_date_submitted)}</td><td>${esc(x.commuter_name || '-')}</td><td>${esc(x.driver_name || '-')}</td><td>${esc(x.plate_number || '-')}</td><td>${esc(x.complaint_type)}<br><small>${esc(x.complaint_description)}</small></td><td><span class="chip ${x.complaint_status === 'open' ? 'mu' : 'ok'}">${esc(x.complaint_status)}</span></td><td>${x.complaint_status === 'open' ? `<button class="mini" onclick="compSet(${x.complaint_id},'resolved')">Resolve</button><button class="mini d" onclick="compSet(${x.complaint_id},'dismissed')">Dismiss</button>` : ''}</td></tr>`).join('')}</table>` : empty('No complaints.')}</div>`;
}
async function compSet(id, st) { await api('admin/complaints/' + id, { method: 'PATCH', body: { complaint_status: st } }).catch(e => toast(e.message, true)); adm('comp'); }

async function anotif(P) {
  P.innerHTML = `<div class="box"><h3>Send notification</h3><div class="fg"><div><label>Audience</label><select id="n_aud"><option value="all">Everyone</option><option value="commuters">Commuters</option><option value="drivers">Drivers</option><option value="operators">Operators</option></select></div><div><label>Title</label><input id="n_t"></div></div><label>Message</label><textarea id="n_m" placeholder="Write your message…"></textarea><button class="btn" onclick="sendNotif()">SEND</button><div class="err" id="n_e"></div></div>`;
}
async function sendNotif() {
  const E = $('n_e'); E.textContent = '';
  try { const r = await api('admin/notifications', { method: 'POST', body: { audience: $('n_aud').value, title: $('n_t').value, message: $('n_m').value } }); E.style.color = '#2a7a5d'; E.textContent = 'Sent to ' + r.sent + ' user(s).'; $('n_t').value = ''; $('n_m').value = ''; }
  catch (e) { E.style.color = '#c0262d'; E.textContent = e.message; }
}

async function astaff(P) {
  const [u, iv] = await Promise.all([api('admin/users'), api('admin/invites')]);
  const st = i => i.used ? ['mu', 'Used'] : i.expires < Date.now() ? ['no', 'Expired'] : ['ok', 'Pending'];
  P.innerHTML = `<div class="grid2"><div class="box"><h3>Invite a new administrator</h3><input id="ie" placeholder="Their email address"><button class="btn" onclick="inv()">CREATE INVITE CODE</button><div class="c" id="ir"></div></div><div class="box"><h3>Administrators</h3>${u.users.filter(x => x.role === 'admin').map(x => `<div class="row" style="font-size:13px;padding:6px 0"><span>${esc(x.name)}<br><small>${esc(x.email)}</small></span><span class="chip ${x.status === 'active' ? 'ok' : 'no'}">${esc(x.status)}</span></div>`).join('') || empty('No admins.')}</div></div>
  <div class="box"><h3>Invitations</h3>${iv.length ? `<table>${thead(['Email', 'Code', 'Expires', 'Status'])}${iv.map(i => `<tr><td>${esc(i.email)}</td><td>${esc(i.code)}</td><td>${fd(i.expires)}</td><td><span class="chip ${st(i)[0]}">${st(i)[1]}</span></td></tr>`).join('')}</table>` : empty('No invitations yet.')}</div>`;
}
async function inv() { try { const r = await api('admin/invites', { method: 'POST', body: { email: $('ie').value } }); $('ir').innerHTML = 'Code: <b>' + esc(r.code) + '</b><br><small>For ' + esc(r.email) + ' · single use · expires in 3 days</small>'; } catch (e) { $('ir').textContent = e.message; } }

/* ============================ boot ============================ */
(async () => {
  try { const c = await api('config'); CFG.staffKey = c.staffKey; CFG.CENTER = c.center; if (!uloc) pos = c.center; } catch { }
  if (tok) try { me = (await api('me')).user; go(me.role === 'admin' ? 'admin' : me.role === 'driver' ? 'driver' : 'home'); } catch { tok = null; store.set('tok', null); }
  if ((!me || me.role !== 'admin') && (location.pathname === '/staff' || location.hash === '#staff')) go(CFG.staffKey && !SK ? 'skey' : 'alogin');
})();

/* ---- admin: route service area ---- */
function fillHere(latId, lngId) {
  if (!navigator.geolocation) { toast('This browser cannot share your location.', true); return; }
  navigator.geolocation.getCurrentPosition(p => { $(latId).value = p.coords.latitude.toFixed(5); $(lngId).value = p.coords.longitude.toFixed(5); toast('Location filled in'); }, () => toast('Could not read your location.', true), { enableHighAccuracy: true, timeout: 10000 });
}
function routeArea(id) {
  const r = ART.find(x => x.route_id === id); if (!r) return;
  dlg(`<div class="dlg-h"><h3>Service area</h3><button class="modal-x" onclick="closeDlg()" aria-label="Close">×</button></div>
  <p class="dlg-p"><b>${esc(r.route_name)}</b><br>Passengers see this route only while their location is inside the circle. Clear it to make the route city-wide.</p>
  <div class="fg"><div><label>Latitude</label><input id="a_lat" type="number" step="any" value="${r.area_lat ?? ''}"></div><div><label>Longitude</label><input id="a_lng" type="number" step="any" value="${r.area_lng ?? ''}"></div><div><label>Radius (km)</label><input id="a_rad" type="number" step="0.1" min="0.1" value="${r.area_radius_m ? r.area_radius_m / 1000 : 3}"></div></div>
  <button class="ghost" type="button" style="margin-top:10px" onclick="fillHere('a_lat','a_lng')">Use my current location</button>
  <div class="err" id="ra_e"></div>
  <div class="dlg-act"><button class="ghost" onclick="saveRouteArea(${id},true)">Clear</button><button class="btn" onclick="saveRouteArea(${id})">Save</button></div>`);
}
async function saveRouteArea(id, clear) {
  const r = ART.find(x => x.route_id === id), E = $('ra_e');
  try {
    await api('admin/routes/' + id, { method: 'PUT', body: { route_name: r.route_name, route_origin: r.route_origin, route_destination: r.route_destination, route_description: r.route_description, route_status: r.route_status, area_lat: clear ? '' : $('a_lat').value, area_lng: clear ? '' : $('a_lng').value, area_radius_km: $('a_rad').value } });
    closeDlg(); toast(clear ? 'Service area cleared' : 'Service area saved'); aroutes($('apane'));
  } catch (e) { if (E) E.textContent = e.message; }
}
