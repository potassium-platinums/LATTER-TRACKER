const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const dbPath = path.join(__dirname, '..', 'data', 'database.db');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

function tableExists(name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
}
function columnExists(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
}
function addColumn(table, column, definition) {
  if (!columnExists(table, column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
function initDB() {
  const schemaPath = path.join(__dirname, '..', 'data', 'schema', 'schema.sql');
  if (fs.existsSync(schemaPath)) db.exec(fs.readFileSync(schemaPath, 'utf8'));

  // Upgrade legacy databases without deleting or rewriting existing letters.
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      email TEXT UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('CLERK','PA','CEO','ADMIN')),
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS user_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(user_id) REFERENCES staff_users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_token ON user_sessions(token_hash);
    CREATE TABLE IF NOT EXISTS passkey_credentials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      credential_id TEXT NOT NULL UNIQUE,
      public_key BLOB NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      transports TEXT,
      device_type TEXT,
      backed_up INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT,
      FOREIGN KEY(user_id) REFERENCES staff_users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS letter_deadlines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sn TEXT NOT NULL UNIQUE,
      action_required TEXT NOT NULL,
      due_at TEXT NOT NULL,
      responsible_user_id INTEGER,
      responsible_role TEXT,
      priority TEXT NOT NULL DEFAULT 'NORMAL',
      status TEXT NOT NULL DEFAULT 'UPCOMING' CHECK(status IN ('UPCOMING','DUE_SOON','DUE_TODAY','OVERDUE','COMPLETED','CANCELLED')),
      completed_at TEXT,
      created_by INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(sn) REFERENCES letters(sn) ON DELETE CASCADE,
      FOREIGN KEY(responsible_user_id) REFERENCES staff_users(id) ON DELETE SET NULL,
      FOREIGN KEY(created_by) REFERENCES staff_users(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_deadlines_due ON letter_deadlines(due_at, status);
    CREATE TABLE IF NOT EXISTS workflow_sla (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      status TEXT NOT NULL UNIQUE,
      target_minutes INTEGER NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS deadline_reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      deadline_id INTEGER NOT NULL,
      reminder_key TEXT NOT NULL,
      scheduled_for TEXT NOT NULL,
      sent_at TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      UNIQUE(deadline_id, reminder_key),
      FOREIGN KEY(deadline_id) REFERENCES letter_deadlines(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY(user_id) REFERENCES staff_users(id) ON DELETE SET NULL
    );
  `);

  // The old schema accidentally made event type globally unique. Rebuild safely
  // so the same event (e.g. SUBMITTED) can exist for many different letters.
  const eventSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='letter_events'").get()?.sql || '';
  if (/type\s+TEXT\s+UNIQUE/i.test(eventSql) || /[\"`]?actor_role[\"`]?\s+IN\s*\(\s*'CLERK'\s*,\s*'PA'\s*,\s*'CEO'\s*\)/i.test(eventSql)) {
    const migrate = db.transaction(() => {
      db.exec(`ALTER TABLE letter_events RENAME TO letter_events_legacy;
        CREATE TABLE letter_events (
          event_id INTEGER PRIMARY KEY AUTOINCREMENT,
          sn TEXT NOT NULL,
          type TEXT NOT NULL,
          actor TEXT NOT NULL,
          actor_role TEXT NOT NULL,
          note TEXT,
          metadata TEXT,
          occurred_at TEXT NOT NULL,
          actor_user_id INTEGER,
          FOREIGN KEY(sn) REFERENCES letters(sn) ON DELETE CASCADE,
          FOREIGN KEY(actor_user_id) REFERENCES staff_users(id) ON DELETE SET NULL
        );
        INSERT INTO letter_events(event_id,sn,type,actor,actor_role,note,metadata,occurred_at)
        SELECT event_id,sn,type,actor,actor_role,note,metadata,occurred_at FROM letter_events_legacy;
        DROP TABLE letter_events_legacy;
        CREATE INDEX IF NOT EXISTS idx_events_sn ON letter_events(sn, occurred_at);
        CREATE INDEX IF NOT EXISTS idx_events_type ON letter_events(type);`);
    });
    migrate();
  } else {
    addColumn('letter_events', 'actor_user_id', 'INTEGER REFERENCES staff_users(id)');
  }
  addColumn('appointments', 'venue', 'TEXT');
  addColumn('letters', 'estimated_response_at', 'TEXT');
  addColumn('letters', 'current_holder_user_id', 'INTEGER REFERENCES staff_users(id)');
  addColumn('letters', 'is_public_trackable', 'INTEGER NOT NULL DEFAULT 1');

  const defaults = [
    ['SUBMITTED', 120], ['FORWARDED_TO_PA', 240], ['RECEIVED_BY_PA', 240],
    ['FORWARDED_TO_CEO', 2880]
  ];
  const addSla = db.prepare('INSERT OR IGNORE INTO workflow_sla(status,target_minutes) VALUES (?,?)');
  defaults.forEach(([status, minutes]) => addSla.run(status, minutes));
}

function insertLetter(sn, owner_name, owner_phone, owner_email, subject, priority, current_status, current_holder) {
  const stmt = db.prepare(`INSERT INTO letters
    (sn,owner_name,owner_phone,owner_email,subject,priority,current_status,current_holder,submitted_at,updated_at)
    VALUES (?,?,?,?,?,?,?, ?,datetime('now'),datetime('now'))`);
  const info = stmt.run(sn, owner_name, owner_phone, owner_email || null, subject, priority, current_status, current_holder);
  return info.lastInsertRowid;
}
function letter_event(sn, event_type, actor, actor_role, note, metadata, actor_user_id = null) {
  db.prepare(`INSERT INTO letter_events(sn,type,actor,actor_role,note,metadata,occurred_at,actor_user_id)
    VALUES(?,?,?,?,?,?,datetime('now'),?)`).run(sn,event_type,actor,actor_role,note,metadata ? JSON.stringify(metadata) : null,actor_user_id);
}
function getLetterByid(id) { return db.prepare('SELECT * FROM letters WHERE id=?').all(id); }
function getLetterBysn(sn) { return db.prepare('SELECT * FROM letters WHERE sn=?').all(sn); }
function getLetterEventsById(sn) { return db.prepare('SELECT event_id,sn,type,actor_role,note,occurred_at FROM letter_events WHERE sn=? ORDER BY occurred_at,event_id').all(sn); }
function updateLetterStatus(sn, status, holder) {
  db.prepare(`UPDATE letters SET current_status=?, current_holder=COALESCE(?,current_holder), updated_at=datetime('now') WHERE sn=?`).run(status, holder || null, sn);
}
function insertappointment(sn, date, venue) { db.prepare('INSERT INTO appointments(sn,appointment_date,venue) VALUES(?,?,?)').run(sn,date,venue||null); }
function insertReply(sn, reply) { db.prepare("INSERT INTO replys(sn,reply_text,replied_at) VALUES(?,?,datetime('now'))").run(sn,reply); }
function getLetterPA() { return db.prepare("SELECT * FROM letters WHERE current_status='FORWARDED_TO_PA' ORDER BY submitted_at").all(); }
function getacknowledPA() { return db.prepare("SELECT * FROM letters WHERE current_status='RECEIVED_BY_PA' ORDER BY submitted_at").all(); }
function getLetterCeo() { return db.prepare("SELECT * FROM letters WHERE current_status='FORWARDED_TO_CEO' ORDER BY submitted_at").all(); }
function getPublicTracking(sn) {
  const letter = db.prepare('SELECT sn,subject,priority,current_status,submitted_at,updated_at,estimated_response_at,is_public_trackable FROM letters WHERE sn=?').get(sn);
  if (!letter || !letter.is_public_trackable) return null;
  const events = getLetterEventsById(sn);
  const deadlineRow = db.prepare("SELECT due_at,status FROM letter_deadlines WHERE sn=? AND status NOT IN ('CANCELLED')").get(sn) || null;
  const deadline = deadlineRow;
  const sla = db.prepare('SELECT status,target_minutes FROM workflow_sla WHERE enabled=1').all();
  const currentSla = sla.find(s => s.status === letter.current_status);
  const lastEvent = events[events.length - 1];
  let estimatedNextAt = null;
  if (lastEvent && currentSla) {
    const start = new Date(lastEvent.occurred_at.replace(' ', 'T') + 'Z');
    estimatedNextAt = new Date(start.getTime() + currentSla.target_minutes * 60000).toISOString();
  }
  return { letter, events, deadline, estimatedNextAt };
}
function audit(user, action, entityType, entityId, details, ip) {
  db.prepare('INSERT INTO audit_log(user_id,action,entity_type,entity_id,details,ip_address) VALUES(?,?,?,?,?,?)')
    .run(user?.id || null,action,entityType,String(entityId || ''),details ? JSON.stringify(details) : null,ip || null);
}
module.exports = { db, initDB, insertLetter, letter_event, getLetterByid, getLetterBysn, getLetterEventsById, updateLetterStatus, insertappointment, insertReply, getLetterPA, getacknowledPA, getLetterCeo, getPublicTracking, audit };
