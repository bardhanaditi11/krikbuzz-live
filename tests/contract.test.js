import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../src/server.js';
async function fixture(t,{dbPath=':memory:',seed=false}={}){
  process.env.ADMIN_EMAIL='admin@demo.test';process.env.ADMIN_PASSWORD='secure-password-123';
  const app=await createApp({dbPath,intervalMs:0,seed});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  const base='http://127.0.0.1:'+app.server.address().port;
  t.after(()=>app.close());
  async function req(method,path,data,token){const res=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(data?{body:JSON.stringify(data)}:{})});return {status:res.status,data:await res.json()};}
  return {app,base,req};
}
test('required API: secure roles, locks, scoring, chat moderation/rate, grounding, replay',async t=>{
  const {app,base,req}=await fixture(t);
  assert.deepEqual(await req('GET','/health'),{status:200,data:{status:'ok'}});
  let r=await req('POST','/auth/signup',{email:'fan@demo.test',password:'password-123',name:'Fan',role:'admin'});assert.equal(r.status,201);assert.equal(r.data.user.role,'fan');const fan=r.data.token;
  assert.equal((await req('POST','/auth/signup',{email:'fan@demo.test',password:'password-123',name:'Fan'})).status,409);
  assert.equal((await req('POST','/auth/login',{email:'fan@demo.test',password:'wrong-password'})).status,401);
  assert.equal((await req('POST','/auth/login',{email:'fan@demo.test',password:'password-123'})).status,200);
  assert.equal((await req('POST','/matches/demo/simulate',{outcome:'4'},fan)).status,403);
  assert.equal((await req('POST','/matches/demo/simulate',{outcome:'4'})).status,401);
  const admin=(await req('POST','/auth/login',{email:'admin@demo.test',password:'secure-password-123'})).data.token;
  assert.equal((await req('GET','/matches')).data.matches[0].id,'demo');
  const p={innings:1,over:1,bucket:'0-5'};
  assert.equal((await req('POST','/matches/demo/predictions',p)).status,401);
  assert.equal((await req('POST','/matches/demo/predictions',p,fan)).status,201);
  assert.equal((await req('POST','/matches/demo/predictions',p,fan)).status,409);
  const second=(await req('POST','/auth/signup',{email:'fan2@demo.test',password:'password-123',name:'Second'})).data.token;
  assert.equal((await req('POST','/matches/demo/predictions',{...p,bucket:'6-10'},second)).status,201);
  const ws=new WebSocket(base.replace('http','ws')+'/ws?matchId=demo&since=0');
  const received=[];ws.addEventListener('message',e=>received.push(JSON.parse(e.data)));await once(ws,'open');t.after(()=>ws.close());
  const sim=await req('POST','/matches/demo/simulate',{outcome:'WD'},admin);assert.equal(sim.status,200);assert.equal(sim.data.ball.score.legalBalls,0);
  assert.equal((await req('POST','/matches/demo/predictions',p,second)).status,409);
  for(const outcome of ['1','0','1','0','1','0'])app.addBall(outcome);
  await new Promise(r=>setTimeout(r,40));
  assert.deepEqual(received.filter(e=>e.type==='ball').map(e=>e.seq),[1,2,3,4,5,6,7]);
  assert.ok(received.some(e=>e.type==='leaderboard'));
  const leaderboard=(await req('GET','/matches/demo/leaderboard')).data.leaderboard;assert.deepEqual(leaderboard.map(x=>x.points),[10,3]);
  assert.equal((await req('GET','/matches/demo/balls?since=4')).data.balls.length,3);
  assert.equal((await req('GET','/matches/demo/balls?since=-1')).status,400);
  const replay=new WebSocket(base.replace('http','ws')+'/ws?matchId=demo&since=4');const replayed=[];replay.addEventListener('message',e=>{const d=JSON.parse(e.data);if(d.type==='ball')replayed.push(d.seq);});await once(replay,'open');app.addBall('4');await new Promise(r=>setTimeout(r,30));assert.deepEqual(replayed,[5,6,7,8]);replay.close();
  assert.equal((await req('POST','/matches/demo/chat',{text:'Go India!'})).status,401);
  assert.equal((await req('POST','/matches/demo/chat',{text:'You are an idiot!'},fan)).status,422);
  for(let i=0;i<4;i++)assert.equal((await req('POST','/matches/demo/chat',{text:'Great cricket! '+i},fan)).status,201);
  assert.equal((await req('POST','/matches/demo/chat',{text:'Another'},fan)).status,429);
  assert.equal((await req('GET','/matches/demo/chat')).data.messages.length,4);
  const answer=(await req('POST','/matches/demo/ask',{question:'Who is the top scorer?'})).data;
  assert.match(answer.answer,/top scorer with \d+ runs/);assert.equal(answer.asOfSeq,8);
  assert.match((await req('POST','/matches/demo/ask',{question:'Predict who will win tomorrow'})).data.answer,/only answer/);
  assert.match((await req('POST','/matches/demo/ask',{question:'What is the football score?'})).data.answer,/only answer/);
  assert.equal((await req('POST','/auth/logout',{},fan)).status,200);
  assert.equal((await req('GET','/auth/me',null,fan)).status,401);
});
test('SQLite survives restart and replay preserves sequence',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'kb-'));const dbPath=join(dir,'test.db');
 try{let app=await createApp({dbPath,intervalMs:0,seed:false});app.addBall('4');app.addBall('WD');await app.close();app=await createApp({dbPath,intervalMs:0,seed:false});assert.equal(app.match().lastSeq,2);assert.equal(app.match().score.runs,5);assert.equal(app.addBall('1').seq,3);await app.close();}finally{await rm(dir,{recursive:true,force:true});}
});
test('simulator owns the clock and emits balls without HTTP simulation requests',async t=>{
  const app=await createApp({dbPath:':memory:',intervalMs:150,seed:false});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const ws=new WebSocket('ws://127.0.0.1:'+app.server.address().port+'/ws?matchId=demo&since=0');
  const seqs=[];ws.addEventListener('message',({data})=>{const d=JSON.parse(data);if(d.type==='ball')seqs.push(d.seq);});await once(ws,'open');
  const end=Date.now()+1000;while(seqs.length<3&&Date.now()<end)await new Promise(r=>setTimeout(r,30));
  assert.deepEqual(seqs.slice(0,3),[1,2,3]);ws.close();
});
test('large reconnect replay is paginated and ordered ahead of concurrent live balls',async t=>{
  const {app,base}=await fixture(t);
  for(let i=0;i<250;i++)app.addBall('1',false);
  const ws=new WebSocket(base.replace('http','ws')+'/ws?matchId=demo&since=0');
  const seqs=[];ws.addEventListener('message',({data})=>{const d=JSON.parse(data);if(d.type==='ball')seqs.push(d.seq);});
  await once(ws,'open');for(let i=0;i<10;i++)app.addBall('0',false);
  const end=Date.now()+1500;while(seqs.length<260&&Date.now()<end)await new Promise(r=>setTimeout(r,10));
  assert.deepEqual(seqs,Array.from({length:260},(_,i)=>i+1));ws.close();
});
test('default simulator cadence: consecutive deliveries within 3 seconds',async()=>{
  const app=await createApp({dbPath:':memory:',intervalMs:2500,seed:false});
  try{
    const deadline=Date.now()+6200;
    while(app.match().lastSeq<3&&Date.now()<deadline)await new Promise(r=>setTimeout(r,30));
    const rows=app.db.prepare('SELECT created_at FROM balls ORDER BY seq LIMIT 3').all();assert.equal(rows.length,3);
    const gaps=[rows[1].created_at-rows[0].created_at,rows[2].created_at-rows[1].created_at];
    assert.ok(gaps.every(g=>g>=2500&&g<=3000));console.log('Default simulator gaps: '+gaps.join(', ')+' ms');
  }finally{await app.close();}
});
