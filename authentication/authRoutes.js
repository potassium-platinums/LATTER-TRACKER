const express = require('express');
const crypto = require('crypto');
const { promisify } = require('util');
const { db, audit } = require('../utils/dbhelper');
const { createSession, destroySession, requireAuth, requireRole } = require('../middleware/authenticate');
const { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } = require('@simplewebauthn/server');
const router = express.Router();
const scrypt = promisify(crypto.scrypt);
const challenges = new Map();
const loginAttempts = new Map();
function loginRateLimited(req) { const key=req.ip; const now=Date.now(); const old=loginAttempts.get(key)||{count:0,until:now+60000}; if(now>old.until){old.count=0;old.until=now+60000;} old.count++; loginAttempts.set(key,old); return old.count>12; }
const rpName = process.env.WEBAUTHN_RP_NAME || 'Letter Tracker';
function requestOrigin(req) { return process.env.WEBAUTHN_ORIGIN || `${req.protocol}://${req.get('host')}`; }
function rpID(req) { return process.env.WEBAUTHN_RP_ID || req.hostname; }
function challengeKey(req, suffix) { return `${req.ip}:${req.cookies?.lt_session || 'anonymous'}:${suffix}`; }
async function passwordHash(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, 64);
  return `scrypt$${salt}$${derived.toString('hex')}`;
}
async function verifyPassword(password, stored) {
  const [scheme,salt,key] = String(stored || '').split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const derived = await scrypt(password,salt,64);
  return crypto.timingSafeEqual(derived,Buffer.from(key,'hex'));
}
router.get('/status', (req,res) => {
  res.json({ adminExists: !!db.prepare("SELECT 1 FROM staff_users WHERE role='ADMIN' LIMIT 1").get(), authenticated: !!req.user, user: req.user ? {id:req.user.id,username:req.user.username,display_name:req.user.display_name,role:req.user.role} : null });
});
router.post('/setup-admin', async (req,res) => {
  try {
    if (db.prepare("SELECT 1 FROM staff_users WHERE role='ADMIN' LIMIT 1").get()) return res.status(409).json({error:'Administrator is already configured.'});
    const token = process.env.BOOTSTRAP_TOKEN;
    if (!token || !req.body.bootstrapToken || Buffer.byteLength(String(token)) !== Buffer.byteLength(String(req.body.bootstrapToken)) || !crypto.timingSafeEqual(Buffer.from(String(token)),Buffer.from(String(req.body.bootstrapToken)))) return res.status(403).json({error:'A valid BOOTSTRAP_TOKEN is required.'});
    const {username,email,displayName,password} = req.body;
    if (!username || !displayName || !password || String(password).length < 12) return res.status(400).json({error:'Username, display name and a password of at least 12 characters are required.'});
    const info = db.prepare('INSERT INTO staff_users(username,email,display_name,role,password_hash) VALUES(?,?,?,?,?)').run(username.trim(),email || null,displayName.trim(),'ADMIN',await passwordHash(password));
    const user = db.prepare('SELECT * FROM staff_users WHERE id=?').get(info.lastInsertRowid);
    createSession(res,user); audit(user,'ADMIN_BOOTSTRAPPED','staff_user',user.id,null,req.ip);
    res.status(201).json({success:true,role:'ADMIN'});
  } catch (e) { res.status(400).json({error:e.code==='SQLITE_CONSTRAINT_UNIQUE'?'Username or email already exists.':'Could not create administrator.'}); }
});
router.post('/login', async (req,res) => {
  if(loginRateLimited(req)) return res.status(429).json({error:'Too many sign-in attempts. Wait a minute and try again.'});
  const {identifier,password} = req.body;
  if (!identifier || !password) return res.status(400).json({error:'Username/email and password are required.'});
  const user = db.prepare('SELECT * FROM staff_users WHERE (username=? COLLATE NOCASE OR email=? COLLATE NOCASE) AND active=1').get(identifier,identifier);
  if (!user || !(await verifyPassword(password,user.password_hash))) return res.status(401).json({error:'Invalid credentials.'});
  createSession(res,user); audit(user,'LOGIN','session',user.id,null,req.ip);
  res.json({success:true,role:user.role,redirect:`/${user.role.toLowerCase()}`});
});
router.post('/logout', (req,res) => { if(req.user) audit(req.user,'LOGOUT','session',req.user.id,null,req.ip); destroySession(req,res); res.json({success:true}); });
router.get('/me', requireAuth, (req,res) => res.json({id:req.user.id,username:req.user.username,email:req.user.email,display_name:req.user.display_name,role:req.user.role}));
router.post('/users', requireRole('ADMIN'), async (req,res) => {
  try {
    const {username,email,displayName,password,role} = req.body;
    const allowed = ['CLERK','PA','CEO','ADMIN'];
    if (!username || !displayName || !password || String(password).length < 12 || !allowed.includes(role)) return res.status(400).json({error:'Provide username, display name, a password of at least 12 characters and a valid role.'});
    const info = db.prepare('INSERT INTO staff_users(username,email,display_name,role,password_hash) VALUES(?,?,?,?,?)').run(username.trim(),email || null,displayName.trim(),role,await passwordHash(password));
    audit(req.user,'STAFF_CREATED','staff_user',info.lastInsertRowid,{username,role},req.ip);
    res.status(201).json({success:true,id:info.lastInsertRowid});
  } catch(e) { res.status(400).json({error:e.code==='SQLITE_CONSTRAINT_UNIQUE'?'Username or email already exists.':'Could not create staff account.'}); }
});
router.get('/users', requireRole('ADMIN'), (req,res) => res.json(db.prepare('SELECT id,username,email,display_name,role,active,created_at FROM staff_users ORDER BY role,display_name').all()));
router.patch('/users/:id', requireRole('ADMIN'), (req,res) => {
  const {active,role} = req.body; const allowed=['CLERK','PA','CEO','ADMIN'];
  if (role && !allowed.includes(role)) return res.status(400).json({error:'Invalid role.'});
  db.prepare('UPDATE staff_users SET active=COALESCE(?,active),role=COALESCE(?,role),updated_at=datetime(\'now\') WHERE id=?').run(active===undefined?null:(active?1:0),role||null,req.params.id);
  if (active === false) db.prepare('DELETE FROM user_sessions WHERE user_id=?').run(req.params.id);
  audit(req.user,'STAFF_UPDATED','staff_user',req.params.id,{active,role},req.ip); res.json({success:true});
});

router.post('/passkeys/register/options', requireAuth, async (req,res) => {
  const creds = db.prepare('SELECT credential_id,transports FROM passkey_credentials WHERE user_id=?').all(req.user.id);
  const options = await generateRegistrationOptions({
    rpName, rpID:rpID(req), userName:req.user.username, userDisplayName:req.user.display_name,
    userID:Buffer.from(String(req.user.id)), attestationType:'none',
    excludeCredentials:creds.map(c=>({id:c.credential_id,transports:c.transports?JSON.parse(c.transports):[]})),
    authenticatorSelection:{residentKey:'preferred',userVerification:'required'}
  });
  challenges.set(challengeKey(req,'register'),{challenge:options.challenge,userId:req.user.id,expires:Date.now()+300000});
  res.json(options);
});
router.post('/passkeys/register/verify', requireAuth, async (req,res) => {
  try {
    const pending=challenges.get(challengeKey(req,'register'));
    if(!pending || pending.expires<Date.now() || pending.userId!==req.user.id) return res.status(400).json({error:'Registration challenge expired. Try again.'});
    const verification=await verifyRegistrationResponse({response:req.body,expectedChallenge:pending.challenge,expectedOrigin:requestOrigin(req),expectedRPID:rpID(req),requireUserVerification:true});
    challenges.delete(challengeKey(req,'register'));
    if(!verification.verified || !verification.registrationInfo) return res.status(400).json({error:'Passkey verification failed.'});
    const info=verification.registrationInfo;
    const credential=info.credential || {id:info.credentialID,publicKey:info.credentialPublicKey,counter:info.counter};
    db.prepare(`INSERT INTO passkey_credentials(user_id,credential_id,public_key,counter,transports,device_type,backed_up)
      VALUES(?,?,?,?,?,?,?)`).run(req.user.id,credential.id,Buffer.from(credential.publicKey),credential.counter,JSON.stringify(req.body.response?.transports || []),info.credentialDeviceType || null,info.credentialBackedUp?1:0);
    audit(req.user,'PASSKEY_REGISTERED','passkey',credential.id,null,req.ip); res.json({verified:true});
  } catch(e) { console.error('Passkey registration error:',e); res.status(400).json({error:'Could not verify this passkey. Check HTTPS and relying-party configuration.'}); }
});
router.post('/passkeys/login/options', async (req,res) => {
  if(loginRateLimited(req)) return res.status(429).json({error:'Too many sign-in attempts. Wait a minute and try again.'});
  const identifier=req.body.identifier;
  const user=identifier ? db.prepare('SELECT * FROM staff_users WHERE (username=? COLLATE NOCASE OR email=? COLLATE NOCASE) AND active=1').get(identifier,identifier) : null;
  const creds=user ? db.prepare('SELECT credential_id,transports FROM passkey_credentials WHERE user_id=?').all(user.id) : [];
  if(!user || !creds.length) return res.status(404).json({error:'No passkey is registered for this account. Use password login.'});
  const options=await generateAuthenticationOptions({rpID:rpID(req),allowCredentials:creds.map(c=>({id:c.credential_id,transports:c.transports?JSON.parse(c.transports):[]})),userVerification:'required'});
  challenges.set(challengeKey(req,'login'),{challenge:options.challenge,userId:user.id,expires:Date.now()+300000});
  res.json(options);
});
router.post('/passkeys/login/verify', async (req,res) => {
  try {
    const pending=challenges.get(challengeKey(req,'login'));
    if(!pending || pending.expires<Date.now()) return res.status(400).json({error:'Authentication challenge expired. Try again.'});
    const user=db.prepare('SELECT * FROM staff_users WHERE id=? AND active=1').get(pending.userId);
    const id=req.body.id || req.body.rawId;
    const credential=db.prepare('SELECT * FROM passkey_credentials WHERE user_id=? AND credential_id=?').get(user.id,id);
    if(!credential) return res.status(401).json({error:'Passkey not recognized.'});
    const verification=await verifyAuthenticationResponse({response:req.body,expectedChallenge:pending.challenge,expectedOrigin:requestOrigin(req),expectedRPID:rpID(req),credential:{id:credential.credential_id,publicKey:Buffer.from(credential.public_key),counter:credential.counter,transports:credential.transports?JSON.parse(credential.transports):[]},requireUserVerification:true});
    challenges.delete(challengeKey(req,'login'));
    if(!verification.verified) return res.status(401).json({error:'Passkey authentication failed.'});
    db.prepare("UPDATE passkey_credentials SET counter=?,last_used_at=datetime('now') WHERE id=?").run(verification.authenticationInfo.newCounter,credential.id);
    createSession(res,user); audit(user,'PASSKEY_LOGIN','session',user.id,null,req.ip); res.json({success:true,redirect:`/${user.role.toLowerCase()}`});
  } catch(e) { console.error('Passkey login error:',e); res.status(401).json({error:'Could not verify passkey authentication.'}); }
});
module.exports=router;
