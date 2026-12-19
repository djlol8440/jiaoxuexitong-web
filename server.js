'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Store}=require('./src/store.cjs'),D=require('./src/domain.cjs');
function createApp({dataDir=path.join(__dirname,'data'),password=process.env.INIT_ADMIN_PASSWORD}={}){
 const store=new Store(dataDir,password),sessions=new Map(),attempts=new Map();
 const publicDir=path.join(__dirname,'public');
 const reply=(res,status,value,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(value));};
 const cookie=(value,age)=>`school_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${process.env.COOKIE_SECURE==='1'?'; Secure':''}`;
 const token=req=>{const m=/(?:^|;\s*)school_session=([A-Za-z0-9_-]+)/.exec(req.headers.cookie||'');return m?.[1]||'';};
 const user=req=>{const s=sessions.get(token(req));if(!s||s.until<Date.now()){sessions.delete(token(req));D.fail(401,'请登录后继续');}const u=store.get('SELECT * FROM users WHERE id=? AND active=1',s.userId);if(!u)D.fail(401,'账号已停用');return u;};
 async function body(req){let chunks=[],length=0;for await(const chunk of req){length+=chunk.length;if(length>128*1024)D.fail(413,'请求过大');chunks.push(chunk);}try{const b=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');if(!b||typeof b!=='object'||Array.isArray(b))D.fail(400,'请求须为对象');return b;}catch(e){D.fail(400,'请求格式错误');}}
 const server=http.createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try{
   let url;try{url=new URL(req.url,'http://localhost');decodeURIComponent(url.pathname);}catch{D.fail(400,'地址格式错误');}
   const route=url.pathname;
   if(req.headers.origin){let origin;try{origin=new URL(req.headers.origin);}catch{D.fail(403,'来源无效');}if(origin.host!==req.headers.host)D.fail(403,'拒绝跨域请求');}
   if(req.method==='GET'&&route==='/api/health')return reply(res,200,{ok:true,version:2});
   if(req.method==='GET'&&['/','/app.js','/app.css'].includes(route)){
    const name=route==='/'?'index.html':route.slice(1);res.writeHead(200,{'Content-Type':name.endsWith('.js')?'text/javascript; charset=utf-8':name.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-cache'});return res.end(fs.readFileSync(path.join(publicDir,name)));
   }
   if(!route.startsWith('/api/'))D.fail(404,'页面不存在');
   if(route==='/api/login'&&req.method==='POST'){
    const ip=req.socket.remoteAddress,now=Date.now();for(const [k,v]of attempts)if(v.until<now)attempts.delete(k);
    const record=attempts.get(ip)||{count:0,until:now+5*60*1000};if(record.count>=10){res.setHeader('Retry-After','300');D.fail(429,'登录尝试过多，请 5 分钟后再试');}record.count++;attempts.set(ip,record);
    const b=await body(req),u=store.get('SELECT * FROM users WHERE username=? AND active=1',String(b.username||''));
    if(!u||!D.verify(b.password,u))D.fail(401,'账号或密码错误');attempts.delete(ip);
    for(const [key,s]of sessions)if(s.until<now||s.userId===u.id)sessions.delete(key);
    const sid=crypto.randomBytes(32).toString('base64url');sessions.set(sid,{userId:u.id,until:now+8*3600000});store.audit(u,'login',{});return reply(res,200,{ok:true},{'Set-Cookie':cookie(sid,8*3600)});
   }
   const u=user(req);
   if(req.method==='GET'){
    if(route==='/api/state')return reply(res,200,store.snapshot(u));
    if(route==='/api/history')return reply(res,200,store.history(u,D.text(url.searchParams.get('studentId'),'学生编号')));
    if(route==='/api/audit'){store.admin(u);return reply(res,200,{rows:store.all('SELECT * FROM audit ORDER BY createdAt DESC LIMIT 300')});}
    if(route==='/api/export'){
     const state=store.snapshot(u);const csvCell=x=>{let s=String(x??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
     const rows=[['学号','姓名','班级','成长积分','可用余额'],...state.students.map(s=>[s.code,s.name,s.className,s.growth,s.balance])];res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="students.csv"','Cache-Control':'no-store'});return res.end('\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n'));
    }
    if(route==='/api/backup'){store.admin(u);const b=store.backup();store.audit(u,'backup',{name:b.name});res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename="${b.name}"`,'Cache-Control':'no-store'});fs.createReadStream(b.file).pipe(res);return;}
    D.fail(404,'接口不存在');
   }
   if(req.method!=='POST')D.fail(405,'请求方法不支持');
   if(route==='/api/logout'){sessions.delete(token(req));return reply(res,200,{ok:true},{'Set-Cookie':cookie('',0)});}
   const b=await body(req),key=req.headers['idempotency-key'];
   const actions={'/api/students':()=>store.saveStudent(u,b),'/api/records':()=>store.saveRecord(u,b),'/api/records/batch':()=>{if(!Array.isArray(b.records)||!b.records.length||b.records.length>100)D.fail(400,'每次批量登记 1–100 名学生');return {records:b.records.map(r=>store.saveRecord(u,r))};},'/api/records/void':()=>store.voidRecord(u,b),'/api/rewards':()=>store.saveReward(u,b),'/api/redemptions':()=>store.redeem(u,b),'/api/redemptions/review':()=>store.review(u,b),'/api/materials':()=>store.saveMaterial(u,b),'/api/users':()=>store.saveUser(u,b),'/api/policy':()=>store.savePolicy(u,b),'/api/password':()=>{
    if(!D.verify(b.oldPassword,u))D.fail(400,'原密码错误');const h=D.passwordHash(b.newPassword);store.run('UPDATE users SET hash=?,salt=? WHERE id=?',h.hash,h.salt,u.id);store.audit(u,'password.change',{});return {id:u.id};
   }};
   if(!actions[route])D.fail(404,'接口不存在');
   const result=store.mutate(u,key,{route,body:b},actions[route]);
   if(route==='/api/users'||route==='/api/password')for(const [key,s]of sessions)if(s.userId===result.id)sessions.delete(key);
   reply(res,200,result);
  }catch(e){if(!res.headersSent){if(!e.status)console.error(e.stack);reply(res,e.status||500,{error:e.status?e.message:'服务器未能完成操作，请稍后重试'});}else res.destroy();}
 });
 server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=5000;
 return {server,store};
}
if(require.main===module){
 const dir=process.env.DATA_DIR||path.join(__dirname,'data');fs.mkdirSync(dir,{recursive:true});const lock=path.join(dir,'server.lock');
 if(fs.existsSync(lock)){const pid=Number(fs.readFileSync(lock,'utf8'));let alive=true;try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')alive=false;}if(alive)throw new Error('此数据目录已有运行中的服务');fs.unlinkSync(lock);}
 fs.writeFileSync(lock,String(process.pid),{flag:'wx'});
 let app;try{app=createApp({dataDir:dir});}catch(e){fs.unlinkSync(lock);throw e;}
 const timer=setInterval(()=>{try{app.store.backup();}catch(e){console.error('自动备份失败',e.message);}},24*3600000);timer.unref();
 const close=()=>{app.server.close(()=>{app.store.close();fs.rmSync(lock,{force:true});process.exit(0);});};process.on('SIGINT',close);process.on('SIGTERM',close);
 app.server.on('error',e=>{console.error(e.message);app.store.close();fs.rmSync(lock,{force:true});process.exit(1);});
 app.server.listen(Number(process.env.PORT||8765),process.env.HOST||'127.0.0.1',()=>console.log('教学工作台 http://127.0.0.1:'+(process.env.PORT||8765)+'；首次管理员密码见 data/initial-admin-password.txt'));
}
module.exports={createApp};
