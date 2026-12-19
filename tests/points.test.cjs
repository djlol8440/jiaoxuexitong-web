const test=require('node:test'),assert=require('node:assert/strict');
const {summarize,normalizeDays}=require('../lib/points-summary');
const cacheFactory=require('../lib/keyed-cache');
test('complete event summary has no 5000-row truncation and respects dates',()=>{
 const events=Array.from({length:6001},()=>({student:'测试甲',date:'2026-12-19',points:1}));
 events.push({student:'测试甲',date:'2026-12-01',points:-4},{student:'测试甲',date:'2026-12-20',points:999},{student:'测试甲',date:'2026-12-19',points:999,enabled:false},{student:'测试甲',points:999});
 const r=summarize(events,7,new Date(2026,11,19));assert.equal(r[0].students[0].net,6001);assert.equal(r[1].students[0].net,5997);assert.equal(r[1].students[0].count,6002);assert.equal(normalizeDays(Infinity),7);
});
test('cache separates date windows and coalesces concurrent reads',async()=>{
 const cache=cacheFactory(10000);let calls=0;const load=async()=>({ok:true,n:++calls});
 const [a,b]=await Promise.all([cache.get('7',load),cache.get('7',load)]);assert.equal(calls,1);assert.deepEqual(a,b);await cache.get('30',load);assert.equal(calls,2);await cache.get('7',load);assert.equal(calls,2);await cache.get('7',load,true);assert.equal(calls,3);
});
test('invalidation prevents late reads from repopulating stale data',async()=>{
 const cache=cacheFactory(10000);let release;const old=cache.get('7',()=>new Promise(r=>release=r));await Promise.resolve();cache.clear();const fresh=await cache.get('7',async()=>({ok:true,n:2}));release({ok:true,n:1});await old;assert.equal((await cache.get('7',()=>{throw Error('unexpected load')})).n,fresh.n);
});
test('unavailable sources are not cached as healthy empty data',async()=>{
 const cache=cacheFactory(10000);await cache.get('7',async()=>({ok:false}));const recovered=await cache.get('7',async()=>({ok:true,n:1}));assert.equal(recovered.n,1);
});
