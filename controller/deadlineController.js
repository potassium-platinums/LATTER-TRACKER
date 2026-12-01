const {db,audit}=require('../utils/dbhelper');
function createDeadline(req,res){
  const {sn,action_required,due_at,responsible_user_id,responsible_role,priority}=req.body;
  const letter=db.prepare('SELECT sn FROM letters WHERE sn=?').get(sn); if(!letter)return res.status(404).json({error:'Letter not found.'});
  if(!action_required || !due_at || Number.isNaN(new Date(due_at).getTime()) || new Date(due_at)<=new Date())return res.status(400).json({error:'A required action and future deadline are required.'});
  try {
    const info=db.prepare(`INSERT INTO letter_deadlines(sn,action_required,due_at,responsible_user_id,responsible_role,priority,created_by) VALUES(?,?,?,?,?,?,?)`).run(sn,action_required,new Date(due_at).toISOString(),responsible_user_id||null,responsible_role||null,priority||'NORMAL',req.user.id);
    const reminders=[['7D',7],['3D',3],['24H',1],['DUE',0]];
    const add=db.prepare('INSERT OR IGNORE INTO deadline_reminders(deadline_id,reminder_key,scheduled_for) VALUES(?,?,?)');
    reminders.forEach(([key,days])=>{const when=new Date(new Date(due_at).getTime()-days*86400000);if(key==='DUE'||when>new Date())add.run(info.lastInsertRowid,key,when.toISOString());});
    audit(req.user,'DEADLINE_CREATED','deadline',info.lastInsertRowid,{sn,due_at,action_required},req.ip); res.status(201).json({success:true,id:info.lastInsertRowid});
  } catch(e){res.status(409).json({error:'A deadline already exists for this letter. Update the existing deadline instead.'});}
}
function updateDeadline(req,res){
  const row=db.prepare('SELECT * FROM letter_deadlines WHERE id=?').get(req.params.id);if(!row)return res.status(404).json({error:'Deadline not found.'});
  const {action_required,due_at,responsible_user_id,responsible_role,priority,status}=req.body;
  if(due_at && Number.isNaN(new Date(due_at).getTime()))return res.status(400).json({error:'Invalid deadline date.'});
  db.prepare(`UPDATE letter_deadlines SET action_required=COALESCE(?,action_required),due_at=COALESCE(?,due_at),responsible_user_id=COALESCE(?,responsible_user_id),responsible_role=COALESCE(?,responsible_role),priority=COALESCE(?,priority),status=COALESCE(?,status),updated_at=datetime('now') WHERE id=?`).run(action_required||null,due_at?new Date(due_at).toISOString():null,responsible_user_id||null,responsible_role||null,priority||null,status||null,req.params.id);
  if(due_at){db.prepare("DELETE FROM deadline_reminders WHERE deadline_id=? AND status='PENDING'").run(req.params.id);const due=new Date(due_at);const add=db.prepare('INSERT OR IGNORE INTO deadline_reminders(deadline_id,reminder_key,scheduled_for) VALUES(?,?,?)');[['7D',7],['3D',3],['24H',1],['DUE',0]].forEach(([key,days])=>{const when=new Date(due.getTime()-days*86400000);if(key==='DUE'||when>new Date())add.run(req.params.id,key,when.toISOString());});}
  if(status==='COMPLETED')db.prepare("UPDATE letter_deadlines SET completed_at=datetime('now') WHERE id=?").run(req.params.id);
  audit(req.user,'DEADLINE_UPDATED','deadline',req.params.id,req.body,req.ip);res.json({success:true});
}
function listCalendar(req,res){const {from,to}=req.query;let sql=`SELECT d.*,l.subject,l.current_status,u.display_name AS responsible_name FROM letter_deadlines d JOIN letters l ON l.sn=d.sn LEFT JOIN staff_users u ON u.id=d.responsible_user_id WHERE 1=1`;const args=[];if(from){sql+=' AND d.due_at>=?';args.push(from);}if(to){sql+=' AND d.due_at<=?';args.push(to);}sql+=' ORDER BY d.due_at';res.json(db.prepare(sql).all(...args));}
function runReminderSweep(){
  const due=db.prepare(`SELECT r.id,r.reminder_key,d.sn,d.action_required,d.due_at,d.responsible_role,d.responsible_user_id FROM deadline_reminders r JOIN letter_deadlines d ON d.id=r.deadline_id WHERE r.status='PENDING' AND datetime(r.scheduled_for)<=datetime(?) AND d.status NOT IN ('COMPLETED','CANCELLED')`).all(new Date().toISOString());
  const insert=db.prepare(`INSERT INTO notifications(sn,recipient,channel,message,status,created_at) VALUES(?,?,'PUSH',?,'PENDING',datetime('now'))`);
  const mark=db.prepare("UPDATE deadline_reminders SET status='QUEUED',sent_at=datetime('now') WHERE id=?");
  const tx=db.transaction(rows=>rows.forEach(r=>{const recipient=r.responsible_user_id?`USER:${r.responsible_user_id}`:(r.responsible_role||'ADMIN');insert.run(r.sn,recipient,`Reminder (${r.reminder_key}): ${r.action_required} is due ${r.due_at}.`);mark.run(r.id);}));tx(due);
  db.prepare("UPDATE letter_deadlines SET status=CASE WHEN datetime(due_at)<=datetime('now') THEN 'OVERDUE' WHEN date(due_at)=date('now') THEN 'DUE_TODAY' WHEN datetime(due_at)<=datetime('now','+3 days') THEN 'DUE_SOON' ELSE 'UPCOMING' END,updated_at=datetime('now') WHERE status NOT IN ('COMPLETED','CANCELLED')").run();
  return due.length;
}
module.exports={createDeadline,updateDeadline,listCalendar,runReminderSweep};
