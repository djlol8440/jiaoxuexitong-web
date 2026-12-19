'use strict';
function normalizeDays(value) { const n=Number(value); return Number.isFinite(n) ? Math.max(1,Math.min(365,Math.floor(n)||7)) : 7; }
function day(date) { return date.getFullYear()+'-'+String(date.getMonth()+1).padStart(2,'0')+'-'+String(date.getDate()).padStart(2,'0'); }
function summarize(events, days, now=new Date()) {
  days=normalizeDays(days);
  const since = n => { const d=new Date(now);d.setHours(0,0,0,0);d.setDate(d.getDate()-n+1);return day(d); };
  const until=day(now), windows=[{days,since:since(days),rows:new Map()},{days:30,since:since(30),rows:new Map()}];
  for(const e of events){if(!e || !e.student || e.enabled===false)continue;const points=Number(e.points),date=String(e.date||'').slice(0,10);if(!Number.isFinite(points)||!points||!/^\d{4}-\d{2}-\d{2}$/.test(date)||date>until)continue;
    for(const w of windows){if(date<w.since)continue;const row=w.rows.get(e.student)||{name:e.student,net:0,add:0,deduct:0,count:0};row.count++;if(points>0)row.add+=points;else row.deduct+=points;w.rows.set(e.student,row);}}
  return windows.map(w=>({days:w.days,since:w.since,until,students:Array.from(w.rows.values(),r=>({...r,add:Math.round(r.add*10)/10,deduct:Math.round(r.deduct*10)/10,net:Math.round((r.add+r.deduct)*10)/10}))}));
}
module.exports={summarize,normalizeDays};
