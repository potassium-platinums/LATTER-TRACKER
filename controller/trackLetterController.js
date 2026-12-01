const {getLetterBysn,getLetterPA,getacknowledPA,getLetterCeo,getPublicTracking,db}=require('../utils/dbhelper');
const findLetterEvent=(req,res)=>{const result=getPublicTracking(String(req.body.sn||''));if(!result)return res.status(404).json({error:'Letter not found or public tracking is disabled.'});res.json(result);};
const getLetterbysn=(req,res)=>{const letter=getLetterBysn(req.params.sn);if(!letter.length)return res.status(404).json({error:'Letter not found.'});res.json(letter);};
const getPALetter=(req,res)=>res.json(getLetterPA());
const getacknowledLetter=(req,res)=>res.json(getacknowledPA());
const getCeoLetter=(req,res)=>res.json(getLetterCeo());
const getDeadlines=(req,res)=>res.json(db.prepare(`SELECT d.*,l.subject,l.current_status,u.display_name AS responsible_name FROM letter_deadlines d JOIN letters l ON l.sn=d.sn LEFT JOIN staff_users u ON u.id=d.responsible_user_id WHERE d.status NOT IN ('CANCELLED','COMPLETED') ORDER BY d.due_at`).all());
module.exports={findLetterEvent,getLetterbysn,getPALetter,getacknowledLetter,getCeoLetter,getDeadlines};
