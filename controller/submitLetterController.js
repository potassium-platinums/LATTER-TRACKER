const { insertLetter, letter_event, getLetterByid, getLetterBysn, updateLetterStatus, insertappointment, insertReply, audit, db } = require('../utils/dbhelper');
const actor = req => ({name:req.user.display_name,role:req.user.role,userId:req.user.id});
function registerLetter(req,res) {
  try {
    const {sn,owner_name,owner_phone,owner_email,subject,priority,deadline_at,action_required}=req.body;
    if(!sn || !owner_name || !owner_phone || !subject || !priority) return res.status(400).json({error:'Serial number, sender name, phone, subject and priority are required.'});
    if(getLetterBysn(sn).length) return res.status(409).json({error:'That serial number is already in use.'});
    if(Boolean(deadline_at) !== Boolean(action_required)) return res.status(400).json({error:'Provide both the required action and its deadline, or leave both blank.'});
    if(deadline_at && action_required) { const due=new Date(deadline_at); if(Number.isNaN(due.getTime()) || due<=new Date()) return res.status(400).json({error:'Deadline must be a valid future date.'}); }
    const a=actor(req);
    const id=db.transaction(()=>{
      const letterId=insertLetter(sn,owner_name,owner_phone,owner_email,subject,priority.toUpperCase(),'SUBMITTED','CLERK');
      letter_event(sn,'SUBMITTED',a.name,a.role,'Letter submitted',null,a.userId);
      updateLetterStatus(sn,'SUBMITTED','CLERK');
      if(deadline_at && action_required) {
        const due=new Date(deadline_at);
        db.prepare('INSERT INTO letter_deadlines(sn,action_required,due_at,responsible_role,priority,created_by) VALUES(?,?,?,?,?,?)').run(sn,action_required,due.toISOString(), 'CEO',priority.toUpperCase(),a.userId);
        const deadlineId=db.prepare('SELECT id FROM letter_deadlines WHERE sn=?').get(sn).id;
        const addReminder=db.prepare('INSERT OR IGNORE INTO deadline_reminders(deadline_id,reminder_key,scheduled_for) VALUES(?,?,?)');
        [['7D',7],['3D',3],['24H',1],['DUE',0]].forEach(([key,days])=>{const when=new Date(due.getTime()-days*86400000);if(key==='DUE'||when>new Date())addReminder.run(deadlineId,key,when.toISOString());});
      }
      return letterId;
    })();
    audit(req.user,'LETTER_REGISTERED','letter',sn,{priority},req.ip);
    res.status(201).json({success:true,letter:getLetterByid(id),message:'Letter registered successfully.'});
  } catch(e) { console.error(e); res.status(500).json({error:'Could not register letter.'}); }
}
function transition(req,res,expectedRoles,status,holder,note) {
  const {sn}=req.body; const letter=getLetterBysn(sn)[0];
  if(!sn || !letter) return res.status(404).json({error:'Letter not found.'});
  if(!expectedRoles.includes(req.user.role) && req.user.role!=='ADMIN') return res.status(403).json({error:'You cannot perform this action.'});
  const allowedPrevious={FORWARDED_TO_PA:['SUBMITTED','RETURNED_TO_CLERK'],RECEIVED_BY_PA:['FORWARDED_TO_PA'],FORWARDED_TO_CEO:['RECEIVED_BY_PA']};
  if(allowedPrevious[status] && !allowedPrevious[status].includes(letter.current_status)) return res.status(409).json({error:`This letter cannot move to ${status} from ${letter.current_status}.`});
  const a=actor(req);
  try {
    letter_event(sn,status,a.name,a.role,note,null,a.userId); updateLetterStatus(sn,status,holder);
    audit(req.user,'LETTER_STATUS_CHANGED','letter',sn,{status},req.ip);
    res.json({success:true,message:note});
  } catch(e) { console.error(e); res.status(500).json({error:'Could not update letter workflow.'}); }
}
function forwardToPA(req,res){return transition(req,res,['CLERK'],'FORWARDED_TO_PA','PA','Letter forwarded to PA');}
function receivedbyPA(req,res){return transition(req,res,['PA'],'RECEIVED_BY_PA','PA','Letter acknowledged by PA');}
function forwardToCeo(req,res){return transition(req,res,['PA'],'FORWARDED_TO_CEO','CEO','Letter forwarded to CEO');}
function replyToLetter(req,res){
  const {sn,reply}=req.body; const letter=getLetterBysn(sn)[0]; if(!letter)return res.status(404).json({error:'Letter not found.'});
  if(req.user.role!=='CEO' && req.user.role!=='ADMIN')return res.status(403).json({error:'Only the CEO can reply.'});
  if(!['FORWARDED_TO_CEO','APPOINTMENT_SET'].includes(letter.current_status))return res.status(409).json({error:'This letter is not currently awaiting CEO action.'});
  if(!reply || !String(reply).trim())return res.status(400).json({error:'Reply text is required.'});
  const a=actor(req); letter_event(sn,'REPLIED',a.name,a.role,'Letter replied',null,a.userId); updateLetterStatus(sn,'REPLIED','OWNER'); insertReply(sn,String(reply).trim());
  db.prepare("UPDATE letter_deadlines SET status='COMPLETED',completed_at=datetime('now'),updated_at=datetime('now') WHERE sn=? AND status NOT IN ('COMPLETED','CANCELLED')").run(sn);
  audit(req.user,'LETTER_REPLIED','letter',sn,null,req.ip); res.json({success:true,message:'Reply recorded.'});
}
function setAppointment(req,res){
  const {sn,appointment_date,venue}=req.body; if(!getLetterBysn(sn).length)return res.status(404).json({error:'Letter not found.'});
  if(!['CEO','ADMIN'].includes(req.user.role))return res.status(403).json({error:'Only the CEO or administrator can schedule appointments.'});
  if(!['FORWARDED_TO_CEO','APPOINTMENT_SET'].includes(getLetterBysn(sn)[0].current_status))return res.status(409).json({error:'This letter is not currently awaiting CEO action.'});
  if(!appointment_date || Number.isNaN(new Date(appointment_date).getTime()))return res.status(400).json({error:'A valid appointment date is required.'});
  const a=actor(req); letter_event(sn,'APPOINTMENT_SET',a.name,a.role,`Appointment set for: ${appointment_date}`,null,a.userId); updateLetterStatus(sn,'APPOINTMENT_SET','CEO'); insertappointment(sn,appointment_date,venue); audit(req.user,'APPOINTMENT_SET','letter',sn,{appointment_date},req.ip); res.json({success:true,message:'Appointment scheduled.'});
}
module.exports={registerLetter,forwardToPA,receivedbyPA,forwardToCeo,replyToLetter,setAppointment};
