'use strict';
const {randomUUID,randomBytes,scryptSync,timingSafeEqual,createHash}=require('node:crypto');
const fail=(status,message)=>{const e=new Error(message);e.status=status;throw e;};
const text=(v,label,max=200)=>{if(typeof v!=='string'||!v.trim()||v.trim().length>max)fail(400,`${label}不能为空，且不能超过 ${max} 字`);return v.trim();};
const integer=(v,label,min,max)=>{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<min||v>max)fail(400,`${label}须为 ${min}–${max} 的整数`);return v;};
const date=v=>{const s=text(v,'日期',10);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s+'T00:00:00Z'))||new Date(s+'T00:00:00Z').toISOString().slice(0,10)!==s)fail(400,'日期无效');return s;};
function today(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function passwordHash(password,salt=randomBytes(16).toString('hex')){text(password,'密码',128);if(password.length<12)fail(400,'密码至少 12 字符');return {salt,hash:scryptSync(password,salt,64).toString('hex')};}
function verify(password,user){if(typeof password!=='string'||password.length>128)return false;const computed=scryptSync(password,user.salt,64);const expected=Buffer.from(user.hash,'hex');return computed.length===expected.length&&timingSafeEqual(computed,expected);}
const DEFAULT_POLICY={version:1,dailyEarnCap:10,manualLimit:5,homework:{excellent:3,done:2,late:1,miss:0,leave:0},behavior:{help:2,service:2,participation:1,disrupt:-1},attendance:{present:0,late:-1,absent:-2,excused:0},exam:{improve5:2,improve10:4}};
const TYPES=['homework','exam','attendance','behavior','knowledge','mentor','manual'];
function validatePolicy(p){const out=structuredClone(DEFAULT_POLICY);out.dailyEarnCap=integer(p.dailyEarnCap,'每日正向积分上限',1,30);out.manualLimit=integer(p.manualLimit,'单次人工调整上限',1,10);for(const kind of ['homework','behavior','attendance','exam'])for(const key of Object.keys(out[kind])){const def=DEFAULT_POLICY[kind][key];out[kind][key]=integer(p[kind]?.[key],'规则分值',def<0?-5:0,def<0?0:5);}return out;}
function scoreRecord(r,policy,baseline){
 if(!TYPES.includes(r.type))fail(400,'记录类型无效');
 const v=r.value||{};let points=0,explanation='仅记录，不计分';
 if(['homework','behavior','attendance'].includes(r.type)){if(!Object.hasOwn(policy[r.type],v.status))fail(400,'请选择有效状态');points=policy[r.type][v.status];explanation=`规则 v${policy.version} · ${r.type}/${v.status}`;}
 if(r.type==='exam'){
   if(typeof v.score!=='number'||typeof v.max!=='number'||!Number.isFinite(v.score)||!Number.isFinite(v.max)||v.max<=0||v.max>1000||v.score<0||v.score>v.max)fail(400,'成绩须在 0 与满分之间');
   if(baseline){const progress=(v.score/v.max-baseline.value.score/baseline.value.max)*100;points=progress>=10-1e-8?policy.exam.improve10:progress>=5-1e-8?policy.exam.improve5:0;explanation=`对比「${baseline.title}」得分率变化 ${progress.toFixed(1)} 个百分点；基线 ${baseline.id}`;}else explanation='首次考试建立基线，不按成绩高低奖励或扣分';
 }
 if(r.type==='knowledge')integer(v.level,'掌握等级',1,5);
 if(r.type==='mentor'&&v.nextDate)date(v.nextDate);
 if(r.type==='manual'){points=integer(v.points,'人工调整',-policy.manualLimit,policy.manualLimit);if(points===0)fail(400,'人工调整不能为零');if(r.detail.length<4)fail(400,'人工调整须填写至少 4 字说明');explanation='人工例外调整：'+r.detail;}
 return {points,explanation};
}
module.exports={fail,text,integer,date,today,passwordHash,verify,DEFAULT_POLICY,TYPES,validatePolicy,scoreRecord,id:randomUUID,digest:v=>createHash('sha256').update(JSON.stringify(v)).digest('hex')};
