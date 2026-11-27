const express=require('express'),{DatabaseSync}=require('node:sqlite'),bcrypt=require('bcryptjs'),jwt=require('jsonwebtoken'),crypto=require('crypto'),path=require('path');
const {PORT=3000,JWT_SECRET,ADMIN_INVITE_CODE,GOOGLE_MAPS_API_KEY='',DB_FILE='mati.db',HOST='127.0.0.1',STAFF_ACCESS_KEY='',STAFF_ALLOWED_IPS=''}=process.env;
if(!JWT_SECRET||!ADMIN_INVITE_CODE){console.error('Missing JWT_SECRET or ADMIN_INVITE_CODE. Copy .env.example to .env and fill it in.');process.exit(1)}
const db=new DatabaseSync(DB_FILE);db.exec('PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;');
db.exec(`CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,role TEXT NOT NULL,name TEXT NOT NULL,first TEXT,email TEXT NOT NULL,admin_id TEXT,phone TEXT NOT NULL,pw TEXT NOT NULL,created TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(role,email));
CREATE UNIQUE INDEX IF NOT EXISTS ux_admin ON users(admin_id) WHERE admin_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS tickets(id TEXT PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,fare INTEGER NOT NULL,price INTEGER NOT NULL,at INTEGER NOT NULL,valid_until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS places(user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,slot INTEGER NOT NULL,name TEXT,addr TEXT,PRIMARY KEY(user_id,slot));
CREATE TABLE IF NOT EXISTS vehicles(id INTEGER PRIMARY KEY,user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,plate TEXT NOT NULL UNIQUE,vtype TEXT,ref TEXT,status TEXT NOT NULL DEFAULT 'pending',remarks TEXT,data TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS vdocs(vehicle_id INTEGER NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,key TEXT NOT NULL,name TEXT,data TEXT NOT NULL,PRIMARY KEY(vehicle_id,key));
CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY,client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,driver_id INTEGER REFERENCES users(id) ON DELETE SET NULL,vehicle_id INTEGER,pickup TEXT NOT NULL,dropoff TEXT NOT NULL,vtype TEXT NOT NULL,pax INTEGER NOT NULL,note TEXT,dist INTEGER NOT NULL,fare INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'requested',rating INTEGER,created INTEGER NOT NULL,updated INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS declines(booking_id INTEGER NOT NULL,driver_id INTEGER NOT NULL,PRIMARY KEY(booking_id,driver_id));
CREATE TABLE IF NOT EXISTS invites(code TEXT PRIMARY KEY,email TEXT NOT NULL,expires INTEGER NOT NULL,used INTEGER DEFAULT 0,by INTEGER);`);
try{db.exec('ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0')}catch{}
try{db.exec('ALTER TABLE users ADD COLUMN online_vid INTEGER')}catch{}
const FARES=[{n:'Single Ride',p:12,h:2},{n:'Day Pass',p:50,h:24},{n:'Weekly',p:250,h:168}];
const app=express();app.use('/api/vehicles',express.json({limit:'12mb'}));
app.use(express.json({limit:'20kb'}));
const hits=new Map(),fails=new Map();
const limit=(q,r,next)=>{const now=Date.now(),h=(hits.get(q.ip)||[]).filter(t=>now-t<9e5);if(h.length>=30)return r.status(429).json({error:'Too many attempts. Try again later.'});h.push(now);hits.set(q.ip,h);next()};
const wrap=f=>(q,r)=>{try{f(q,r)}catch(e){console.error(e);r.status(500).json({error:'Server error'})}};
const pub=u=>({id:u.id,role:u.role,name:u.name,first:u.first,email:u.email,phone:u.phone});
const auth=role=>(q,r,next)=>{try{const{id}=jwt.verify((q.headers.authorization||'').slice(7),JWT_SECRET),u=db.prepare('SELECT * FROM users WHERE id=?').get(id);if(!u||u.disabled||(role&&u.role!==role))throw 0;q.user=u;next()}catch{r.status(401).json({error:'Not authorized'})}};
const clean=(s,n=120)=>String(s??'').trim().slice(0,n);
/* ---- staff protection: optional network allow-list + secret staff key ---- */
const ips=STAFF_ALLOWED_IPS.split(',').map(x=>x.trim()).filter(Boolean),ipOf=q=>(q.ip||'').replace('::ffff:','');
const ipOk=q=>!ips.length||['127.0.0.1','::1'].includes(ipOf(q))||ips.includes(ipOf(q));
const staffGate=(q,r,next)=>{
 if(!ipOk(q))return r.status(403).json({error:'Not allowed from this network.'});
 if(STAFF_ACCESS_KEY){const k=ipOf(q)+'|key',f=fails.get(k)||{n:0,t:0},recent=Date.now()-f.t<9e5;
  if(f.n>=5&&recent)return r.status(429).json({error:'Too many wrong keys. Try again in 15 minutes.'});
  const a=Buffer.from(String(q.headers['x-staff-key']||'')),b=Buffer.from(STAFF_ACCESS_KEY);
  if(a.length!==b.length||!crypto.timingSafeEqual(a,b)){fails.set(k,{n:(recent?f.n:0)+1,t:Date.now()});return r.status(403).json({error:'Invalid staff access key.'})}
  fails.delete(k)}
 next()};
const adminOnly=(q,r,next)=>(q.body&&q.body.role==='admin')?staffGate(q,r,next):next();

app.get('/api/config',(q,r)=>r.json({key:GOOGLE_MAPS_API_KEY,center:{lat:6.9553,lng:126.2167},staffKey:!!STAFF_ACCESS_KEY,rates:RATES}));
app.post('/api/staff/check',limit,staffGate,(q,r)=>r.json({ok:true}));

app.post('/api/register',limit,adminOnly,wrap((q,r)=>{const b=q.body,a=b.role==='admin',role=a?'admin':b.role==='driver'?'driver':'client',email=clean(b.email).toLowerCase(),phone=clean(b.phone).replace(/\s/g,''),pw=String(b.password||''),
 name=a?clean(b.name):[b.first,b.middle,b.last].map(x=>clean(x,50)).filter(Boolean).join(' ');
 const noAdmin=!db.prepare("SELECT 1 FROM users WHERE role='admin'").get(),inv=(a&&!noAdmin)?db.prepare('SELECT * FROM invites WHERE code=? AND used=0 AND expires>? AND email=?').get(clean(b.inviteCode,40),Date.now(),email):null;
 const bad=(!name||(!a&&!clean(b.first)))?'Please fill in all required fields.':!/^\S+@\S+\.\S+$/.test(email)?'Enter a valid email address.':!/^09\d{9}$/.test(phone)?'Mobile number must look like 09XX XXX XXXX.':pw.length<6?'Password must be at least 6 characters.':(a&&!clean(b.adminId))?'Admin ID is required.':(a&&!(noAdmin?b.inviteCode===ADMIN_INVITE_CODE:inv))?'Invalid or expired invitation code.':'';
 if(bad)return r.status(400).json({error:bad});
 try{db.prepare('INSERT INTO users(role,name,first,email,admin_id,phone,pw) VALUES(?,?,?,?,?,?,?)').run(role,name,a?name.split(' ')[0]:clean(b.first,50),email,a?clean(b.adminId,40).toLowerCase():null,phone,bcrypt.hashSync(pw,10))}
 catch{return r.status(409).json({error:'Account already exists.'})}
 if(inv)db.prepare('UPDATE invites SET used=1 WHERE code=?').run(inv.code);
 r.json({ok:true})}));

app.post('/api/login',limit,adminOnly,wrap((q,r)=>{const role=q.body.role==='admin'?'admin':q.body.role==='driver'?'driver':'client',id=clean(q.body.id).toLowerCase(),
 u=db.prepare('SELECT * FROM users WHERE role=? AND (email=? OR admin_id=?)').get(role,id,id);
 const k=role+id,fl=fails.get(k)||{n:0,t:0},recent=Date.now()-fl.t<9e5;
 if(fl.n>=5&&recent)return r.status(429).json({error:'Too many failed attempts. Try again in 15 minutes.'});
 if(!u||!bcrypt.compareSync(String(q.body.password||''),u.pw)){fails.set(k,{n:(recent?fl.n:0)+1,t:Date.now()});return r.status(401).json({error:'Incorrect email or password.'})}
 fails.delete(k);if(u.disabled)return r.status(403).json({error:'This account is suspended.'});r.json({token:jwt.sign({id:u.id},JWT_SECRET,{expiresIn:u.role==='admin'?'8h':'7d'}),user:pub(u)})}));
app.get('/api/me',auth(),(q,r)=>r.json({user:pub(q.user)}));

app.get('/api/places',auth(),wrap((q,r)=>{const d=[{name:'Work',addr:''},{name:'Home',addr:''}];
 db.prepare('SELECT slot,name,addr FROM places WHERE user_id=?').all(q.user.id).forEach(x=>{if(d[x.slot])d[x.slot]={name:x.name,addr:x.addr}});r.json(d)}));
app.put('/api/places',auth(),wrap((q,r)=>{if(!Array.isArray(q.body)||q.body.length!==2)return r.status(400).json({error:'Invalid places'});
 const up=db.prepare('INSERT INTO places VALUES(?,?,?,?) ON CONFLICT(user_id,slot) DO UPDATE SET name=excluded.name,addr=excluded.addr');
 q.body.forEach((p,i)=>up.run(q.user.id,i,clean(p.name,40),clean(p.addr,160)));r.json({ok:true})}));

app.get('/api/tickets',auth('client'),wrap((q,r)=>r.json(db.prepare('SELECT id,fare,price,at,valid_until FROM tickets WHERE user_id=? ORDER BY at').all(q.user.id))));
app.post('/api/tickets',auth('client'),wrap((q,r)=>{const f=FARES[q.body.fare];if(!f)return r.status(400).json({error:'Unknown fare'});
 const id='MCT-'+crypto.randomBytes(4).toString('hex').toUpperCase(),at=Date.now();
 db.prepare('INSERT INTO tickets VALUES(?,?,?,?,?,?)').run(id,q.user.id,q.body.fare,f.p,at,at+f.h*36e5);r.json({id})}));

app.use('/api/admin',(q,r,next)=>ipOk(q)?next():r.status(403).json({error:'Not allowed from this network.'}));
/* ---- driver / operator vehicle registration ---- */
const VREQ=['owner','dl','dlx','addr','vtype','plate','mvfile','make','model','year','color','engine','chassis','fuel','seats','orno','crno','regx','ftype','fno','fx','route','ins','polno','insx','emno','emx'],
 VOPT=['dlr','drug','body','bodyno','fcase','assoc','pmv','pmvx'],DK=['d_or','d_cr','d_dl','d_fr','d_ins','d_em','d_ph'];
function vclean(b){const d={};for(const k of [...VREQ,...VOPT])d[k]=clean(b?.data?.[k],120);
 const miss=VREQ.filter(k=>!d[k]);if(miss.length)return{error:'Please fill in all required fields ('+miss.slice(0,3).join(', ')+'...).'};
 if(!/^\d{4}$/.test(d.year)||+d.year<1980||+d.year>new Date().getFullYear()+1)return{error:'Enter a valid year model.'};
 if(!(+d.seats>0&&+d.seats<=80))return{error:'Enter a valid passenger capacity.'};
 for(const k of ['dlx','regx','fx','insx','emx','drug','pmvx'])if(d[k]&&isNaN(Date.parse(d[k])))return{error:'Invalid date entered.'};
 d.plate=d.plate.toUpperCase().replace(/\s+/g,' ');
 const docs={};for(const k of DK){const x=b?.docs?.[k];if(x){if(typeof x.data!=='string'||!/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,/.test(x.data)||x.data.length>1.8e6)return{error:'Invalid or too large file: '+k};docs[k]={name:clean(x.name,80),data:x.data}}}
 return{d,docs}}
const vOut=v=>({id:v.id,ref:v.ref,plate:v.plate,vtype:v.vtype,status:v.status,remarks:v.remarks,created:v.created,updated:v.updated,data:JSON.parse(v.data)});
const vdocs=id=>db.prepare('SELECT key FROM vdocs WHERE vehicle_id=?').all(id).map(x=>x.key);
const vsaveDocs=(id,docs)=>{const s=db.prepare('INSERT INTO vdocs VALUES(?,?,?,?) ON CONFLICT(vehicle_id,key) DO UPDATE SET name=excluded.name,data=excluded.data');for(const k in docs)s.run(id,k,docs[k].name,docs[k].data)};
app.get('/api/vehicles',auth('driver'),wrap((q,r)=>r.json(db.prepare('SELECT * FROM vehicles WHERE user_id=? ORDER BY id DESC').all(q.user.id).map(v=>({...vOut(v),docs:vdocs(v.id)})))));
app.post('/api/vehicles',auth('driver'),wrap((q,r)=>{const c=vclean(q.body);if(c.error)return r.status(400).json({error:c.error});
 if(DK.some(k=>!c.docs[k]))return r.status(400).json({error:'Please attach all required documents.'});
 const now=Date.now();let id;try{id=db.prepare('INSERT INTO vehicles(user_id,plate,vtype,data,created,updated) VALUES(?,?,?,?,?,?)').run(q.user.id,c.d.plate,c.d.vtype,JSON.stringify(c.d),now,now).lastInsertRowid}catch{return r.status(409).json({error:'This plate number is already registered.'})}
 vsaveDocs(id,c.docs);r.json({id:Number(id)})}));
app.put('/api/vehicles/:id',auth('driver'),wrap((q,r)=>{const v=db.prepare('SELECT * FROM vehicles WHERE id=? AND user_id=?').get(+q.params.id,q.user.id);
 if(!v)return r.status(404).json({error:'Vehicle not found.'}); const c=vclean(q.body);if(c.error)return r.status(400).json({error:c.error});
 try{db.prepare("UPDATE vehicles SET plate=?,vtype=?,data=?,status='pending',remarks=NULL,updated=? WHERE id=?").run(c.d.plate,c.d.vtype,JSON.stringify(c.d),Date.now(),v.id)}catch{return r.status(409).json({error:'This plate number is already registered.'})}
 vsaveDocs(v.id,c.docs);r.json({ok:true})}));
app.get('/api/vehicles/:id/doc/:key',auth(),wrap((q,r)=>{const v=db.prepare('SELECT user_id FROM vehicles WHERE id=?').get(+q.params.id);
 if(!v||(q.user.role!=='admin'&&v.user_id!==q.user.id)||(q.user.role==='admin'&&!ipOk(q)))return r.status(404).json({error:'Not found'});
 const d=db.prepare('SELECT name,data FROM vdocs WHERE vehicle_id=? AND key=?').get(+q.params.id,q.params.key);if(!d)return r.status(404).json({error:'Document not found'});r.json({name:d.name,data:d.data})}));
app.get('/api/admin/vehicles',auth('admin'),wrap((q,r)=>r.json(db.prepare("SELECT v.*,u.name owner,u.phone,u.email FROM vehicles v JOIN users u ON u.id=v.user_id ORDER BY CASE v.status WHEN 'pending' THEN 0 ELSE 1 END,v.updated DESC LIMIT 300").all().map(v=>({...vOut(v),owner:v.owner,phone:v.phone,email:v.email,docs:vdocs(v.id)})))));
app.post('/api/admin/vehicles/:id/review',auth('admin'),wrap((q,r)=>{const v=db.prepare('SELECT * FROM vehicles WHERE id=?').get(+q.params.id);if(!v)return r.status(404).json({error:'Vehicle not found.'});
 const st=q.body.status,rem=clean(q.body.remarks,300);if(!['approved','rejected'].includes(st))return r.status(400).json({error:'Invalid decision.'});
 if(st==='rejected'&&!rem)return r.status(400).json({error:'Please add remarks explaining what must be fixed.'});
 const ref=v.ref||('PUV-'+new Date().getFullYear()+'-'+String(v.id).padStart(4,'0'));
 db.prepare('UPDATE vehicles SET status=?,remarks=?,ref=?,updated=? WHERE id=?').run(st,rem||null,st==='approved'?ref:(v.ref||null),Date.now(),v.id);r.json({ok:true,ref})}));
/* ---- bookings: clients request rides, drivers accept ---- */
const RATES={'Tricycle':[20,10],'UV Express':[50,15]},ACT="('requested','accepted','arrived','ongoing')",DACT="('accepted','arrived','ongoing')",NX={accepted:'arrived',arrived:'ongoing',ongoing:'completed'};
const fareOf=(vt,km)=>{const[b,p]=RATES[vt];return Math.round(b+Math.max(0,km-1)*p)};
const sweep=()=>db.prepare("UPDATE bookings SET status='cancelled',updated=? WHERE status='requested' AND created<?").run(Date.now(),Date.now()-9e5);
const bOut=b=>({id:b.id,pickup:b.pickup,dropoff:b.dropoff,vtype:b.vtype,pax:b.pax,note:b.note,km:+(b.dist/1000).toFixed(1),fare:b.fare,status:b.status,rating:b.rating,created:b.created,updated:b.updated});
app.post('/api/bookings',auth('client'),wrap((q,r)=>{sweep();const b=q.body,vt=b.vtype,pickup=clean(b.pickup,160),dropoff=clean(b.dropoff,160),pax=Math.round(+b.pax||1),dist=Math.round(Math.min(50000,Math.max(100,+b.dist_m||2000)));
 if(!RATES[vt])return r.status(400).json({error:'Choose a ride type.'});if(!pickup||!dropoff)return r.status(400).json({error:'Enter a pickup and drop-off.'});
 if(pax<1||pax>(vt==='Tricycle'?4:12))return r.status(400).json({error:'Invalid number of passengers.'});
 if(db.prepare("SELECT 1 FROM bookings WHERE client_id=? AND status IN "+ACT).get(q.user.id))return r.status(409).json({error:'You already have an active booking.'});
 const now=Date.now(),id=db.prepare('INSERT INTO bookings(client_id,pickup,dropoff,vtype,pax,note,dist,fare,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)').run(q.user.id,pickup,dropoff,vt,pax,clean(b.note,120),dist,fareOf(vt,dist/1000),now,now).lastInsertRowid;r.json({id:Number(id)})}));
app.get('/api/bookings/active',auth('client'),wrap((q,r)=>{sweep();
 const b=db.prepare("SELECT b.*,d.name dname,d.phone dphone,v.data vdata,v.plate FROM bookings b LEFT JOIN users d ON d.id=b.driver_id LEFT JOIN vehicles v ON v.id=b.vehicle_id WHERE b.client_id=? AND (b.status IN "+ACT+" OR (b.status='completed' AND b.rating IS NULL)) ORDER BY b.id DESC LIMIT 1").get(q.user.id);
 if(!b)return r.json(null);const vd=b.vdata?JSON.parse(b.vdata):{};r.json({...bOut(b),driver:b.dname?{name:b.dname,phone:b.dphone,plate:b.plate,vehicle:[vd.color,vd.make,vd.model].filter(Boolean).join(' ')}:null})}));
app.get('/api/bookings',auth('client'),wrap((q,r)=>r.json(db.prepare("SELECT * FROM bookings WHERE client_id=? AND status IN ('completed','cancelled') ORDER BY id DESC LIMIT 10").all(q.user.id).map(bOut))));
app.post('/api/bookings/:id/cancel',auth('client'),wrap((q,r)=>{const x=db.prepare("UPDATE bookings SET status='cancelled',updated=? WHERE id=? AND client_id=? AND status IN ('requested','accepted','arrived')").run(Date.now(),+q.params.id,q.user.id);
 x.changes?r.json({ok:true}):r.status(400).json({error:'This ride can no longer be cancelled.'})}));
app.post('/api/bookings/:id/rate',auth('client'),wrap((q,r)=>{const n=Math.round(+q.body.rating);if(!(n>=0&&n<=5))return r.status(400).json({error:'Invalid rating.'});
 db.prepare("UPDATE bookings SET rating=? WHERE id=? AND client_id=? AND status='completed' AND rating IS NULL").run(n,+q.params.id,q.user.id);r.json({ok:true})}));
const busy=id=>db.prepare("SELECT 1 FROM bookings WHERE driver_id=? AND status IN "+DACT).get(id);
app.get('/api/driver/state',auth('driver'),wrap((q,r)=>{sweep();const u=q.user,vs=db.prepare("SELECT id,plate,vtype FROM vehicles WHERE user_id=? AND status='approved'").all(u.id),ov=vs.find(v=>v.id===u.online_vid),
 act=db.prepare("SELECT b.*,c.name client,c.phone cphone FROM bookings b JOIN users c ON c.id=b.client_id WHERE b.driver_id=? AND b.status IN "+DACT+" ORDER BY b.id DESC LIMIT 1").get(u.id),
 reqs=(ov&&!act)?db.prepare("SELECT * FROM bookings WHERE status='requested' AND vtype=? AND id NOT IN (SELECT booking_id FROM declines WHERE driver_id=?) ORDER BY id DESC LIMIT 10").all(ov.vtype,u.id):[],
 sum=since=>{const x=db.prepare("SELECT COUNT(*) n,COALESCE(SUM(fare),0) s FROM bookings WHERE driver_id=? AND status='completed' AND updated>=?").get(u.id,since);return{n:x.n,sum:x.s}},
 d0=new Date();d0.setHours(0,0,0,0);const rt=db.prepare('SELECT AVG(rating) a,COUNT(*) n FROM bookings WHERE driver_id=? AND rating>0').get(u.id);
 r.json({online:!!ov,vehicleId:ov?ov.id:null,vehicles:vs,requests:reqs.map(bOut),active:act?{...bOut(act),client:act.client,cphone:act.cphone}:null,today:sum(d0.getTime()),week:sum(d0.getTime()-6*864e5),total:sum(0),rating:rt.a||0,ratings:rt.n})}));
app.get('/api/driver/trips',auth('driver'),wrap((q,r)=>r.json(db.prepare("SELECT b.*,c.name client FROM bookings b JOIN users c ON c.id=b.client_id WHERE b.driver_id=? AND b.status IN ('completed','cancelled') ORDER BY b.updated DESC LIMIT 50").all(q.user.id).map(b=>({...bOut(b),client:b.client})))));
app.post('/api/driver/online',auth('driver'),wrap((q,r)=>{const u=q.user;
 if(!q.body.online){if(busy(u.id))return r.status(400).json({error:'Finish your current trip first.'});db.prepare('UPDATE users SET online_vid=NULL WHERE id=?').run(u.id);return r.json({ok:true})}
 const v=db.prepare("SELECT id,data FROM vehicles WHERE id=? AND user_id=? AND status='approved'").get(+q.body.vehicleId,u.id);if(!v)return r.status(400).json({error:'Choose one of your approved vehicles.'});
 const d=JSON.parse(v.data),ex=[['dlx','driver’s license'],['regx','registration'],['fx','franchise'],['insx','insurance'],['emx','emission test']].find(([k])=>Date.parse(d[k])<Date.now());
 if(ex)return r.status(400).json({error:'Your '+ex[1]+' has expired. Update it in the Vehicles tab before going online.'});
 db.prepare('UPDATE users SET online_vid=? WHERE id=?').run(v.id,u.id);r.json({ok:true})}));
app.post('/api/driver/bookings/:id/accept',auth('driver'),wrap((q,r)=>{sweep();const u=q.user,ov=u.online_vid?db.prepare("SELECT id,vtype FROM vehicles WHERE id=? AND user_id=? AND status='approved'").get(u.online_vid,u.id):null;
 if(!ov)return r.status(400).json({error:'Go online first.'});if(busy(u.id))return r.status(400).json({error:'Finish your current trip first.'});
 const x=db.prepare("UPDATE bookings SET driver_id=?,vehicle_id=?,status='accepted',updated=? WHERE id=? AND status='requested' AND vtype=?").run(u.id,ov.id,Date.now(),+q.params.id,ov.vtype);
 x.changes?r.json({ok:true}):r.status(409).json({error:'This booking is no longer available.'})}));
app.post('/api/driver/bookings/:id/decline',auth('driver'),wrap((q,r)=>{db.prepare('INSERT OR IGNORE INTO declines VALUES(?,?)').run(+q.params.id,q.user.id);r.json({ok:true})}));
app.post('/api/driver/bookings/:id/release',auth('driver'),wrap((q,r)=>{const x=db.prepare("UPDATE bookings SET status='requested',driver_id=NULL,vehicle_id=NULL,updated=? WHERE id=? AND driver_id=? AND status IN ('accepted','arrived')").run(Date.now(),+q.params.id,q.user.id);
 if(!x.changes)return r.status(400).json({error:'This trip cannot be released.'});db.prepare('INSERT OR IGNORE INTO declines VALUES(?,?)').run(+q.params.id,q.user.id);r.json({ok:true})}));
app.post('/api/driver/bookings/:id/status',auth('driver'),wrap((q,r)=>{const b=db.prepare('SELECT * FROM bookings WHERE id=? AND driver_id=?').get(+q.params.id,q.user.id);
 if(!b||NX[b.status]!==q.body.status)return r.status(400).json({error:'Invalid step.'});db.prepare('UPDATE bookings SET status=?,updated=? WHERE id=?').run(q.body.status,Date.now(),b.id);r.json({ok:true})}));
app.get('/api/admin/users',auth('admin'),wrap((q,r)=>{const users=db.prepare('SELECT u.id,u.role,u.name,u.email,u.phone,u.created,u.disabled,(SELECT COUNT(*) FROM tickets WHERE user_id=u.id) tickets FROM users u ORDER BY u.id DESC').all(),t=db.prepare('SELECT COUNT(*) n,COALESCE(SUM(price),0) s FROM tickets').get();
 r.json({users,stats:{clients:users.filter(u=>u.role==='client').length,admins:users.filter(u=>u.role==='admin').length,tickets:t.n,revenue:t.s}})}));
app.delete('/api/admin/users/:id',auth('admin'),wrap((q,r)=>{if(+q.params.id===q.user.id)return r.status(400).json({error:'You cannot delete yourself.'});
 db.prepare('DELETE FROM users WHERE id=?').run(+q.params.id);r.json({ok:true})}));
app.get('/api/admin/verify/:id',auth('admin'),wrap((q,r)=>{const t=db.prepare('SELECT t.*,u.name FROM tickets t JOIN users u ON u.id=t.user_id WHERE t.id=?').get(q.params.id.toUpperCase());
 if(!t)return r.status(404).json({error:'Ticket not found'});r.json({valid:t.valid_until>Date.now(),fare:FARES[t.fare].n,name:t.name,until:t.valid_until})}));

function overview(U,T){const now=Date.now(),day=864e5,sd=t=>{const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')},sum=x=>x.reduce((s,t)=>s+t.price,0),
 daily=[...Array(7)].map((_,i)=>{const d=sd(now-(6-i)*day),x=T.filter(t=>sd(t.at)===d);return{d,n:x.length,rev:sum(x)}}),
 fares=[0,1,2].map(f=>{const x=T.filter(t=>t.fare===f);return{fare:f,n:x.length,rev:sum(x)}});
 return{kpi:{clients:U.filter(u=>u.role==='client').length,admins:U.filter(u=>u.role==='admin').length,tickets:T.length,revenue:sum(T),active:T.filter(t=>t.valid_until>now).length,today:daily[6].rev,newUsers:U.filter(u=>now-new Date(u.created).getTime()<7*day).length},daily,fares}}
app.get('/api/admin/overview',auth('admin'),wrap((q,r)=>r.json(overview(db.prepare('SELECT role,created FROM users').all(),db.prepare('SELECT fare,price,at,valid_until FROM tickets').all()))));
app.get('/api/admin/tickets',auth('admin'),wrap((q,r)=>r.json(db.prepare('SELECT t.id,t.fare,t.price,t.at,t.valid_until,u.name FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.at DESC LIMIT 200').all())));
app.get('/api/admin/invites',auth('admin'),wrap((q,r)=>r.json(db.prepare('SELECT code,email,expires,used FROM invites ORDER BY expires DESC LIMIT 50').all())));
app.post('/api/admin/users/:id/toggle',auth('admin'),wrap((q,r)=>{if(+q.params.id===q.user.id)return r.status(400).json({error:'You cannot suspend yourself.'});db.prepare('UPDATE users SET disabled=1-disabled WHERE id=?').run(+q.params.id);r.json({ok:true})}));
app.post('/api/admin/invites',auth('admin'),wrap((q,r)=>{const email=clean(q.body.email).toLowerCase();if(!/^\S+@\S+\.\S+$/.test(email))return r.status(400).json({error:'Enter a valid email.'});
 const code='STAFF-'+crypto.randomBytes(4).toString('hex').toUpperCase();db.prepare('INSERT INTO invites VALUES(?,?,?,0,?)').run(code,email,Date.now()+2592e5,q.user.id);r.json({code,email})}));
app.get('/staff',(q,r)=>{if(!ipOk(q))return r.status(404).send('Not found');r.set('X-Robots-Tag','noindex');r.sendFile(path.join(__dirname,'public','index.html'))});
app.use(express.static(path.join(__dirname,'public')));
app.listen(PORT,HOST,()=>{console.log('Mati City Transit running on http://localhost:'+PORT+(HOST==='127.0.0.1'?' (this computer only)':' (host '+HOST+')'));
 if(!STAFF_ACCESS_KEY)console.warn('WARNING: STAFF_ACCESS_KEY is not set. Anyone who can reach /staff can attempt an admin login.');
 if(ADMIN_INVITE_CODE==='MATI-ADMIN-2026')console.warn('WARNING: change ADMIN_INVITE_CODE from the default before creating the first admin.')});
