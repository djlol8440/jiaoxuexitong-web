'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const D=require('./domain.cjs');
class Store {
 constructor(dir,initialPassword){
  this.dir=dir;fs.mkdirSync(dir,{recursive:true});this.db=new DatabaseSync(path.join(dir,'school.sqlite'));
  this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA application_id=1247306546; PRAGMA user_version=2; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,role TEXT NOT NULL,hash TEXT NOT NULL,salt TEXT NOT NULL,studentIds TEXT NOT NULL DEFAULT '[]',active INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS students (id TEXT PRIMARY KEY,code TEXT UNIQUE NOT NULL,name TEXT NOT NULL,className TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY,studentId TEXT NOT NULL REFERENCES students(id),type TEXT NOT NULL,subject TEXT NOT NULL,date TEXT NOT NULL,title TEXT NOT NULL,detail TEXT NOT NULL,value TEXT NOT NULL,points INTEGER NOT NULL,explanation TEXT NOT NULL,policyVersion INTEGER NOT NULL,version INTEGER NOT NULL,createdBy TEXT NOT NULL REFERENCES users(id),updatedAt TEXT NOT NULL,void INTEGER NOT NULL DEFAULT 0);
  CREATE UNIQUE INDEX IF NOT EXISTS unique_activity ON records(studentId,type,subject,date,title) WHERE void=0;
  CREATE TABLE IF NOT EXISTS ledger (id TEXT PRIMARY KEY,studentId TEXT NOT NULL REFERENCES students(id),recordId TEXT,kind TEXT NOT NULL,points INTEGER NOT NULL,reason TEXT NOT NULL,actor TEXT NOT NULL,createdAt TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS ledger_student ON ledger(studentId,createdAt);
  CREATE INDEX IF NOT EXISTS records_student_date ON records(studentId,date);
  CREATE TABLE IF NOT EXISTS rewards (id TEXT PRIMARY KEY,name TEXT NOT NULL,cost INTEGER NOT NULL CHECK(cost>0),stock INTEGER NOT NULL CHECK(stock>=0),active INTEGER NOT NULL DEFAULT 1,version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS redemptions (id TEXT PRIMARY KEY,studentId TEXT NOT NULL REFERENCES students(id),rewardId TEXT NOT NULL REFERENCES rewards(id),name TEXT NOT NULL,cost INTEGER NOT NULL,status TEXT NOT NULL,createdBy TEXT NOT NULL,reviewedBy TEXT,createdAt TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS materials (id TEXT PRIMARY KEY,type TEXT NOT NULL,title TEXT NOT NULL,subject TEXT NOT NULL,date TEXT NOT NULL,url TEXT NOT NULL,notes TEXT NOT NULL,createdBy TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1);
  CREATE TABLE IF NOT EXISTS requests (actor TEXT NOT NULL,key TEXT NOT NULL,hash TEXT NOT NULL,response TEXT NOT NULL,PRIMARY KEY(actor,key));
  CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,detail TEXT NOT NULL,createdAt TEXT NOT NULL);
  `);
  if(!this.get('SELECT 1 FROM settings WHERE key=?','policy'))this.run('INSERT INTO settings VALUES (?,?)','policy',JSON.stringify(D.DEFAULT_POLICY));
  if(!this.get('SELECT 1 FROM users LIMIT 1')){
   const secret=initialPassword||require('node:crypto').randomBytes(18).toString('base64url');const h=D.passwordHash(secret);
   this.run('INSERT INTO users(id,username,name,role,hash,salt) VALUES (?,?,?,?,?,?)',D.id(),'admin','管理员','admin',h.hash,h.salt);
   if(!initialPassword)fs.writeFileSync(path.join(dir,'initial-admin-password.txt'),secret,{mode:0o600,flag:'wx'});
  }
 }
 get(sql,...args){return this.db.prepare(sql).get(...args);} all(sql,...args){return this.db.prepare(sql).all(...args);} run(sql,...args){return this.db.prepare(sql).run(...args);}
 policy(){return JSON.parse(this.get('SELECT value FROM settings WHERE key=?','policy').value);}
 audit(user,action,detail){this.run('INSERT INTO audit VALUES (?,?,?,?,?)',D.id(),user.id,action,JSON.stringify(detail),new Date().toISOString());}
 mutate(user,key,body,fn){
  D.text(key,'请求编号',100);this.db.exec('BEGIN IMMEDIATE');
  try {const hash=D.digest(body),old=this.get('SELECT * FROM requests WHERE actor=? AND key=?',user.id,key);if(old){if(old.hash!==hash)D.fail(409,'同一请求编号不能提交不同内容');this.db.exec('COMMIT');return JSON.parse(old.response);}
   const result=fn();this.run('INSERT INTO requests VALUES (?,?,?,?)',user.id,key,hash,JSON.stringify(result));this.db.exec('COMMIT');return result;
  }catch(e){if(this.db.isTransaction)this.db.exec('ROLLBACK');if(/UNIQUE constraint/.test(e.message))D.fail(409,'同一事项或编号已存在，请修改原记录，不要重复录入');throw e;}
 }
 admin(u){if(u.role!=='admin')D.fail(403,'仅管理员可操作');}
 access(u,id,active=true){const s=this.get('SELECT * FROM students WHERE id=?',id);if(!s)D.fail(404,'学生不存在');if(u.role!=='admin'&&!JSON.parse(u.studentIds).includes(id))D.fail(403,'无权访问该学生');if(active&&!s.active)D.fail(409,'学生已归档');return s;}
 ledger(u,studentId,recordId,kind,points,reason){this.run('INSERT INTO ledger VALUES (?,?,?,?,?,?,?,?)',D.id(),studentId,recordId,kind,points,reason,u.id,new Date().toISOString());}
 balance(id){return this.get('SELECT COALESCE(SUM(points),0) n FROM ledger WHERE studentId=?',id).n;}
 readRecord(id){const r=this.get('SELECT * FROM records WHERE id=?',id);return r?{...r,value:JSON.parse(r.value)}:null;}
 saveRecord(u,b){
  this.access(u,D.text(b.studentId,'学生编号'));const old=b.id?this.readRecord(b.id):null;
  if(b.id&&!old)D.fail(404,'记录不存在');if(old){this.access(u,old.studentId);if(old.studentId!==b.studentId)D.fail(400,'记录不能转移到其他学生');if(old.void)D.fail(409,'已撤销的记录不可编辑');if(old.version!==b.version)D.fail(409,'记录已被其他人更新，请刷新');if(u.role!=='admin'&&old.createdBy!==u.id)D.fail(403,'只能修改本人创建的记录');}
  const r={id:old?.id||D.id(),studentId:b.studentId,type:D.text(b.type,'类型'),subject:D.text(b.subject||'综合','学科',30),date:D.date(b.date),title:D.text(b.title,'事项名称',100),detail:typeof b.detail==='string'?b.detail.trim():'',value:b.value||{}};
  if(r.detail.length>4000)D.fail(400,'记录说明不能超过 4000 字');if(r.date>D.today())D.fail(400,'实际记录不能使用未来日期，教学计划请在资料页登记');
  if(old&&old.type!==r.type)D.fail(400,'记录类型不可更换');
  // A previous exam already used as a baseline cannot be silently changed.
  if(old&&old.type==='exam'&&this.all('SELECT * FROM records WHERE studentId=? AND type=? AND void=0',r.studentId,'exam').some(x=>x.id!==old.id&&JSON.parse(x.value)._baselineId===old.id))D.fail(409,'已有考试引用此成绩作为基线，请先撤销后续相关考试再修正');
  let baseline=null;
  if(r.type==='exam'){
   if(old&&old.value._baselineId)baseline=this.readRecord(old.value._baselineId);
   else {const row=this.get('SELECT id FROM records WHERE studentId=? AND type=? AND subject=? AND date<? AND void=0 ORDER BY date DESC,updatedAt DESC LIMIT 1',r.studentId,'exam',r.subject,r.date);if(row)baseline=this.readRecord(row.id);}
   if(baseline&&(baseline.subject!==r.subject||baseline.date>=r.date))D.fail(400,'修改后学科或日期与已固定的考试基线不一致，请撤销后重新登记');
   r.value={score:r.value.score,max:r.value.max,_baselineId:baseline?.id||null};
  }
  const policy=this.policy(),scored=D.scoreRecord(r,policy,baseline);
  const earned=this.get('SELECT COALESCE(SUM(points),0) n FROM records WHERE studentId=? AND date=? AND void=0 AND points>0 AND id<>?',r.studentId,r.date,r.id).n;
  const points=scored.points>0?Math.min(scored.points,Math.max(0,policy.dailyEarnCap-earned)):scored.points;
  const explanation=scored.explanation+(points!==scored.points?`；每日正向上限 ${policy.dailyEarnCap}，本次计入 ${points}`:'');
  if(old)this.ledger(u,r.studentId,r.id,'correction',-old.points,'冲销旧版本：'+old.title);
  const version=(old?.version||0)+1;
  this.run(`INSERT INTO records VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)
   ON CONFLICT(id) DO UPDATE SET subject=excluded.subject,date=excluded.date,title=excluded.title,detail=excluded.detail,value=excluded.value,points=excluded.points,explanation=excluded.explanation,policyVersion=excluded.policyVersion,version=excluded.version,updatedAt=excluded.updatedAt`,r.id,r.studentId,r.type,r.subject,r.date,r.title,r.detail,JSON.stringify(r.value),points,explanation,policy.version,version,old?.createdBy||u.id,new Date().toISOString());
  this.ledger(u,r.studentId,r.id,'growth',points,r.title);this.audit(u,old?'record.edit':'record.create',{before:old,after:{...r,points,version}});return {id:r.id,points,version,explanation};
 }
 voidRecord(u,b){const r=this.readRecord(b.id);if(!r)D.fail(404,'记录不存在');this.access(u,r.studentId);if(u.role!=='admin'&&r.createdBy!==u.id)D.fail(403,'只能撤销本人记录');if(r.version!==b.version)D.fail(409,'记录版本已更新');if(r.void)D.fail(409,'记录已撤销');if(r.type==='exam'&&this.all('SELECT value FROM records WHERE studentId=? AND type=? AND void=0',r.studentId,'exam').some(x=>JSON.parse(x.value)._baselineId===r.id))D.fail(409,'请先撤销引用此基线的后续考试');const reason=D.text(b.reason,'撤销原因',300);this.ledger(u,r.studentId,r.id,'correction',-r.points,'撤销：'+reason);this.run('UPDATE records SET void=1,version=version+1 WHERE id=?',r.id);this.audit(u,'record.void',{id:r.id,reason});return {ok:true};}
 redeem(u,b){this.access(u,b.studentId);const r=this.get('SELECT * FROM rewards WHERE id=? AND active=1',b.rewardId);if(!r)D.fail(404,'奖励已下架');if(!r.stock)D.fail(409,'库存不足');if(this.balance(b.studentId)<r.cost)D.fail(409,'可兑换余额不足');const id=D.id();this.run('UPDATE rewards SET stock=stock-1,version=version+1 WHERE id=?',r.id);this.run('INSERT INTO redemptions VALUES (?,?,?,?,?,?,?,?,?)',id,b.studentId,r.id,r.name,r.cost,'pending',u.id,null,new Date().toISOString());this.ledger(u,b.studentId,id,'reserve',-r.cost,'预留兑换：'+r.name);this.audit(u,'redemption.request',{id,studentId:b.studentId,cost:r.cost});return {id,status:'pending'};}
 review(u,b){this.admin(u);const r=this.get('SELECT * FROM redemptions WHERE id=?',b.id);if(!r)D.fail(404,'兑换不存在');if(!['approve','reject','cancel'].includes(b.action))D.fail(400,'操作无效');if(b.action==='cancel'?r.status!=='approved':r.status!=='pending')D.fail(409,'兑换状态已经改变，请刷新');const status={approve:'approved',reject:'rejected',cancel:'cancelled'}[b.action];const reason=D.text(b.reason,'处理说明',300);if(b.action!=='approve'){this.ledger(u,r.studentId,r.id,'refund',r.cost,'兑换退款：'+reason);this.run('UPDATE rewards SET stock=stock+1,version=version+1 WHERE id=?',r.rewardId);}this.run('UPDATE redemptions SET status=?,reviewedBy=? WHERE id=?',status,u.id,r.id);this.audit(u,'redemption.'+b.action,{id:r.id,reason});return {id:r.id,status};}
 saveStudent(u,b){this.admin(u);const code=D.text(b.code,'学号',40),name=D.text(b.name,'姓名',40),className=D.text(b.className,'班级',40);const id=b.id||D.id();if(b.id&&!this.get('SELECT 1 FROM students WHERE id=?',id))D.fail(404,'学生不存在');this.run('INSERT INTO students VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code,name=excluded.name,className=excluded.className,active=excluded.active',id,code,name,className,b.active===false?0:1);this.audit(u,'student.save',{id,code,name,className});return {id};}
 saveReward(u,b){this.admin(u);const id=b.id||D.id(),old=this.get('SELECT * FROM rewards WHERE id=?',id);if(b.id&&!old)D.fail(404,'奖励不存在');if(old&&old.version!==b.version)D.fail(409,'库存或奖励已更新，请刷新后修改');this.run('INSERT INTO rewards VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,cost=excluded.cost,stock=excluded.stock,active=excluded.active,version=excluded.version',id,D.text(b.name,'奖励名称',80),D.integer(b.cost,'所需积分',1,500),D.integer(b.stock,'库存',0,10000),b.active===false?0:1,(old?.version||0)+1);this.audit(u,'reward.save',{id});return {id};}
 saveMaterial(u,b){if(!['plan','paper'].includes(b.type))D.fail(400,'资料类型无效');const id=b.id||D.id(),old=this.get('SELECT * FROM materials WHERE id=?',id);if(b.id&&!old)D.fail(404,'资料不存在');if(old&&old.version!==b.version)D.fail(409,'资料已更新，请刷新');if(old&&u.role!=='admin'&&old.createdBy!==u.id)D.fail(403,'只能修改本人资料');const url=String(b.url||'').trim();if(url&&!/^https?:\/\//i.test(url))D.fail(400,'档案链接只支持 http/https');if(url.length>2000)D.fail(400,'链接过长');const notes=String(b.notes||'');if(notes.length>10000)D.fail(400,'备注过长');this.run('INSERT INTO materials VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,subject=excluded.subject,date=excluded.date,url=excluded.url,notes=excluded.notes,version=excluded.version',id,b.type,D.text(b.title,'标题',150),D.text(b.subject,'学科',30),D.date(b.date),url,notes,old?.createdBy||u.id,(old?.version||0)+1);this.audit(u,'material.save',{id});return {id};}
 saveUser(u,b){this.admin(u);if(!['admin','teacher'].includes(b.role))D.fail(400,'角色无效');const id=b.id||D.id(),old=this.get('SELECT * FROM users WHERE id=?',id);if(b.id&&!old)D.fail(404,'账号不存在');if(id===u.id&&(b.active===false||b.role!=='admin'))D.fail(409,'不能停用或降级当前管理员');const students=Array.isArray(b.studentIds)?b.studentIds:[];for(const sid of students)if(!this.get('SELECT 1 FROM students WHERE id=?',sid))D.fail(400,'授权学生不存在');const h=b.password?D.passwordHash(b.password):old;if(!h)D.fail(400,'新账号需要密码');this.run('INSERT INTO users VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,role=excluded.role,hash=excluded.hash,salt=excluded.salt,studentIds=excluded.studentIds,active=excluded.active',id,D.text(b.username,'账号',40),D.text(b.name,'显示名称',40),b.role,h.hash,h.salt,JSON.stringify(students),b.active===false?0:1);this.audit(u,'user.save',{id,role:b.role});return {id};}
 savePolicy(u,b){this.admin(u);const old=this.policy();if(b.version!==old.version)D.fail(409,'规则已更新，请刷新');const next={...D.validatePolicy(b),version:old.version+1};this.run('UPDATE settings SET value=? WHERE key=?',JSON.stringify(next),'policy');this.audit(u,'policy.update',{before:old,after:next});return next;}
 snapshot(u){const permitted=s=>u.role==='admin'||JSON.parse(u.studentIds).includes(s.id);const students=this.all('SELECT * FROM students ORDER BY className,code').filter(permitted).map(s=>({...s,balance:this.balance(s.id),growth:this.get("SELECT COALESCE(SUM(points),0) n FROM ledger WHERE studentId=? AND kind IN ('growth','correction')",s.id).n}));const ids=new Set(students.map(s=>s.id));return {user:{id:u.id,name:u.name,role:u.role},students,policy:this.policy(),rewards:this.all('SELECT * FROM rewards ORDER BY active DESC,cost'),redemptions:this.all('SELECT * FROM redemptions ORDER BY createdAt DESC').filter(r=>ids.has(r.studentId)),materials:this.all('SELECT * FROM materials ORDER BY date DESC'),users:u.role==='admin'?this.all('SELECT id,username,name,role,studentIds,active FROM users').map(r=>({...r,studentIds:JSON.parse(r.studentIds)})):[],updatedAt:new Date().toISOString()};}
 history(u,studentId){this.access(u,studentId,false);return {records:this.all('SELECT * FROM records WHERE studentId=? ORDER BY date DESC,updatedAt DESC',studentId).map(r=>({...r,value:JSON.parse(r.value)})),ledger:this.all('SELECT * FROM ledger WHERE studentId=? ORDER BY createdAt DESC,rowid DESC',studentId)};}
 backup(){const dir=path.join(this.dir,'backups');fs.mkdirSync(dir,{recursive:true});const name='school-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+D.id().slice(0,8)+'.sqlite';const file=path.join(dir,name);this.db.prepare('VACUUM INTO ?').run(file);return {file,name};}
 close(){this.db.close();}
}
module.exports={Store};
