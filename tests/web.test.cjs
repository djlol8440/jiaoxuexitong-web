'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {spawn,spawnSync}=require('node:child_process');
const source=path.join(__dirname,'..');
async function freePort(){return new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});}
test('three web services: startup, authentication and security boundaries', {timeout:60000}, async t=>{
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'jx-web-test-'));
 fs.cpSync(source,temp,{recursive:true,filter:p=>!['.git','node_modules','.local-secrets.json'].includes(path.basename(p))});
 const children=[];let logs='';
 t.after(async()=>{for(const child of children)child.kill();await Promise.all(children.map(child=>child.exitCode!==null?Promise.resolve():new Promise(r=>child.once('exit',r))));fs.rmSync(temp,{recursive:true,force:true});});
 const ports=[await freePort(),await freePort(),await freePort()];
 const env={...process.env,TEACHING_PORT:String(ports[0]),POINTS_PORT:String(ports[1]),PORT:String(ports[2]),POINTS_BASE_URL:'http://127.0.0.1:'+ports[1],EXCHANGE_BASE_URL:'http://127.0.0.1:'+ports[2]};
 const seed=spawnSync(process.execPath,['scripts/seed-demo.cjs'],{cwd:temp,env,encoding:'utf8'});assert.equal(seed.status,0,seed.stderr);
 const secrets=JSON.parse(fs.readFileSync(path.join(temp,'.local-secrets.json'),'utf8'));
 for(const file of ['server.js','积分中心/points-server.js','积分兑换系统/server.js']){const c=spawn(process.execPath,[file],{cwd:temp,env,windowsHide:true,stdio:['ignore','pipe','pipe']});children.push(c);c.stdout.on('data',b=>logs+=b);c.stderr.on('data',b=>logs+=b);}
 const bases=ports.map(p=>'http://127.0.0.1:'+p);
 for(const base of bases){let ready=false;for(let i=0;i<100;i++){try{const r=await fetch(base,{signal:AbortSignal.timeout(500)});await r.text();if(r.status===200){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready,'Service failed to start: '+base+'\n'+logs);}
 const post=(base,url,data,headers={})=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
 await t.test('admin login and anonymous data protection',async()=>{const anon=await fetch(bases[0]+'/api/data');assert.equal(anon.status,401);const r=await post(bases[0],'/api/auth',{account:'admin',pass:secrets.admin});const j=await r.json();assert.equal(j.valid,true);assert.equal(j.role,'admin');assert.match(r.headers.get('set-cookie'),/HttpOnly/i);const data=await fetch(bases[0]+'/api/data',{headers:{Cookie:r.headers.get('set-cookie').split(';')[0]}});assert.equal(data.status,200);});
 await t.test('unknown mentor cannot auto-register or use date-derived password',async()=>{for(const pass of [secrets.teacher,'123456','51523']){const r=await post(bases[0],'/api/auth',{account:'unknown-mentor',pass});assert.equal((await r.json()).valid,false);}const d=JSON.parse(fs.readFileSync(path.join(temp,'教学数据_导师.json')));assert.equal(d.teachers['unknown-mentor'],undefined);});
 await t.test('points center and exchange login',async()=>{let r=await post(bases[1],'/api/login',{code:secrets.center});assert.equal((await r.json()).ok,true);r=await post(bases[2],'/api/admin/login',{code:secrets.exchange});assert.equal((await r.json()).ok,true);const cookie=r.headers.get('set-cookie').split(';')[0];r=await fetch(bases[2]+'/api/teacher/points-config',{headers:{Cookie:cookie}});assert.equal(r.status,200);assert.equal((await r.json()).ok,true);});
 await t.test('malformed paths, cross-origin requests and private files',async()=>{for(const base of bases){const bad=await fetch(base+'/%ZZ');assert.equal(bad.status,400);const cross=await post(base,'/api/login',{}, {Origin:'https://untrusted.example'});assert.equal(cross.status,403);const privateFile=await fetch(base+'/.local-secrets.json');assert.ok([401,403,404].includes(privateFile.status));}});
 await t.test('teaching overview windows agree with student detail after adjustments',async()=>{
   let r=await post(bases[1],'/api/login',{code:secrets.center}); const centerCookie=r.headers.get('set-cookie').split(';')[0];
   const date=new Date();date.setDate(date.getDate()-15);const oldDate=date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0');
   for(const row of [{points:4,date:oldDate},{points:2}]) { r=await post(bases[1],'/api/manual',{student:'测试学生甲',reason:'集成测试',by:'admin',...row},{Cookie:centerCookie});assert.equal((await r.json()).ok,true); }
   r=await post(bases[0],'/api/auth',{account:'admin',pass:secrets.admin}); const cookie=r.headers.get('set-cookie').split(';')[0];
   const get=async url=>(await fetch(bases[0]+url,{headers:{Cookie:cookie}})).json();
   const a=await get('/api/points/overview?days=7'),b=await get('/api/points/overview?days=30');
   assert.equal(a.sources.center.ok,true);assert.equal(b.sources.center.ok,true);
   const first=a.students.find(s=>s.name==='测试学生甲'),second=b.students.find(s=>s.name==='测试学生甲');
   assert.equal(first.delta.days,7);assert.equal(second.delta.days,30);assert.ok(second.delta.net-first.delta.net>=4);
   const detail=await get('/api/points/detail?name='+encodeURIComponent('测试学生甲')+'&days=30');assert.equal(detail.delta.net,second.delta.net);assert.equal(detail.points,second.points);
   const short=await get('/api/points/detail?name='+encodeURIComponent('测试学生甲')+'&days=7');assert.equal(short.delta.net,first.delta.net);assert.ok(detail.manualRecords.some(r=>r.points===4&&r.date===oldDate));
 });
 await t.test('login rate limiting',async()=>{let r;for(let i=0;i<22;i++)r=await post(bases[0],'/api/auth',{account:'unknown',pass:'wrong'});assert.equal(r.status,429);});
 await t.test('only three synthetic exchange students',()=>{const db=JSON.parse(fs.readFileSync(path.join(temp,'积分兑换系统/data/db.json')));assert.equal(db.students.length,3);assert.ok(db.students.every(s=>s.name.startsWith('测试学生')));assert.equal(db.meta.quickEnter,false);});
});
