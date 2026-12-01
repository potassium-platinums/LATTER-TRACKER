const express=require('express');
const {registerLetter,forwardToPA,receivedbyPA,forwardToCeo,replyToLetter,setAppointment}=require('../controller/submitLetterController');
const {findLetterEvent,getLetterbysn,getPALetter,getacknowledLetter,getCeoLetter,getDeadlines}=require('../controller/trackLetterController');
const {requireAuth,requireRole}=require('../middleware/authenticate');
const {createDeadline,updateDeadline,listCalendar}=require('../controller/deadlineController');
const router=express.Router();
const trackHits=new Map();
function limitPublicTracking(req,res,next){const now=Date.now();const entry=trackHits.get(req.ip)||{count:0,reset:now+60000};if(now>entry.reset){entry.count=0;entry.reset=now+60000;}entry.count++;trackHits.set(req.ip,entry);if(entry.count>30)return res.status(429).json({error:'Too many tracking lookups. Try again shortly.'});next();}
// Public, privacy-limited tracking API.
router.post('/track_letter',limitPublicTracking,findLetterEvent);
// Staff workflow APIs.
router.post('/register_letter',requireRole('CLERK','ADMIN'),registerLetter);
router.post('/forward_to_pa',requireRole('CLERK','ADMIN'),forwardToPA);
router.post('/acknowledge_letter',requireRole('PA','ADMIN'),receivedbyPA);
router.post('/forward_to_ceo',requireRole('PA','ADMIN'),forwardToCeo);
router.post('/reply_to_letter',requireRole('CEO','ADMIN'),replyToLetter);
router.post('/set_appointment',requireRole('CEO','ADMIN'),setAppointment);
router.get('/get_letter/:sn',requireAuth,getLetterbysn);
router.get('/pa_letter',requireRole('PA','ADMIN'),getPALetter);
router.get('/acknowledged',requireRole('PA','ADMIN'),getacknowledLetter);
router.get('/ceo_letter',requireRole('CEO','ADMIN'),getCeoLetter);
router.get('/sla',requireRole('ADMIN'),(req,res)=>{const {db}=require('../utils/dbhelper');res.json(db.prepare('SELECT * FROM workflow_sla ORDER BY status').all());});
router.put('/sla/:status',requireRole('ADMIN'),(req,res)=>{const {db,audit}=require('../utils/dbhelper');const minutes=Number(req.body.target_minutes);if(!Number.isInteger(minutes)||minutes<1||minutes>525600)return res.status(400).json({error:'Target minutes must be between 1 and 525600.'});const result=db.prepare("UPDATE workflow_sla SET target_minutes=?,enabled=COALESCE(?,enabled),updated_at=datetime('now') WHERE status=?").run(minutes,req.body.enabled===undefined?null:(req.body.enabled?1:0),req.params.status);if(!result.changes)return res.status(404).json({error:'SLA stage not found.'});audit(req.user,'SLA_UPDATED','workflow_sla',req.params.status,{minutes},req.ip);res.json({success:true});});
router.get('/deadlines',requireAuth,getDeadlines);
router.post('/deadlines',requireRole('CLERK','PA','CEO','ADMIN'),createDeadline);
router.patch('/deadlines/:id',requireRole('CLERK','PA','CEO','ADMIN'),updateDeadline);
router.get('/calendar',requireAuth,listCalendar);
router.get('/notifications',requireAuth,(req,res)=>{
 const {db}=require('../utils/dbhelper');
 const rows=db.prepare("SELECT id,sn,recipient,message,status,created_at FROM notifications WHERE recipient IN (?,?) ORDER BY created_at DESC LIMIT 100").all(`USER:${req.user.id}`,req.user.role);
 res.json(rows);
});
module.exports=router;
