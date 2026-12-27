import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {command,parseResp} from '../src/redis.js';
import {createApp} from '../src/server.js';
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,ms=3000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await delay(10);}throw Error('Timed out');}
// Minimal Redis protocol harness; it does real TCP pub/sub and responds to
// AUTH/SUBSCRIBE/PUBLISH. It is deliberately not represented as real Redis.
async function protocolHarness(){
  const clients=new Map();let publishCount=0,drop=false;
  const server=net.createServer(sock=>{
    clients.set(sock,new Set());let buf=Buffer.alloc(0);
    sock.on('error',()=>{});sock.on('close',()=>clients.delete(sock));
    sock.on('data',data=>{
      buf=Buffer.concat([buf,data]);let parsed;
      while((parsed=parseResp(buf))){buf=buf.subarray(parsed.next);const [cmd,channel,value]=parsed.value;
        if(cmd==='AUTH')sock.write('+OK\r\n');
        else if(cmd==='SUBSCRIBE'){clients.get(sock).add(channel);sock.write(command('subscribe',channel,'1'));}
        else if(cmd==='PUBLISH'){
          publishCount++;let n=0;for(const [c,channels] of clients)if(channels.has(channel)){n++;if(!drop)c.write(command('message',channel,value));}
          sock.write(':'+n+'\r\n');
        }else sock.write('-ERR unsupported\r\n');
      }
    });
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {url:'redis://127.0.0.1:'+server.address().port,get count(){return publishCount;},setDrop:v=>drop=v,async close(){for(const c of clients.keys())c.destroy();await new Promise(r=>server.close(r));}};
}
async function spawnNode(dbPath,redisUrl,pollMs=100,interval=0,channel='krikbuzz:test:'+process.pid){
  const child=fork(new URL('./fixtures/instance.js',import.meta.url),[],{
    env:{...process.env,DB_PATH:dbPath,REDIS_URL:redisUrl,REDIS_CHANNEL:channel,TEST_INTERVAL:String(interval),TEST_POLL:String(pollMs),ADMIN_EMAIL:'admin@multi.test',ADMIN_PASSWORD:'multi-admin-password',LLM_BASE_URL:'',LLM_API_KEY:'',LLM_MODEL:'',REQUIRE_AI_MODERATION:'false'},
    stdio:['ignore','ignore','inherit','ipc']
  });
  const ready=await Promise.race([once(child,'message'),once(child,'exit').then(([code])=>{throw Error('Instance exited: '+code);})]);
  const [{port,pid}]=ready;const base='http://127.0.0.1:'+port;
  return {child,base,pid,async close(){if(child.exitCode===null&&child.connected){child.send('close');await once(child,'exit');}}};
}
async function req(node,method,path,data,token){
  const r=await fetch(node.base+'/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(data?{body:JSON.stringify(data)}:{})});
  return {status:r.status,data:await r.json()};
}
async function makeSocket(node,since,receive){
  const socket=new WebSocket(node.base.replace('http','ws')+'/ws?matchId=demo&since='+since);
  const events=[];socket.addEventListener('message',e=>{const d=JSON.parse(e.data);events.push(d);receive?.(d);});await once(socket,'open');return {socket,events};
}
async function exercise(t,redisUrl,kind){
  const dir=await mkdtemp(join(tmpdir(),'kb-multi-')),db=join(dir,'shared.sqlite');
  const channel='krikbuzz:test:'+process.pid+':'+Date.now(),nodes=[],sockets=[];
  // Cleanup in reverse order even on failure.
  t.after(async()=>{for(const s of sockets)s.socket.close();for(const n of nodes)await n.close();await rm(dir,{recursive:true,force:true});});
  const a=await spawnNode(db,redisUrl,100,0,channel);nodes.push(a);
  const b=await spawnNode(db,redisUrl,100,0,channel);nodes.push(b);assert.notEqual(a.pid,b.pid);
  await until(async()=> (await req(a,'GET','/system/status')).data.realtime.connected&&(await req(b,'GET','/system/status')).data.realtime.connected);
  const fan=(await req(a,'POST','/auth/signup',{email:'fan@multi.test',name:'Cross node',password:'password123'})).data.token;
  assert.equal((await req(b,'GET','/auth/me',null,fan)).status,200);
  const admin=(await req(a,'POST','/auth/login',{email:'admin@multi.test',password:'multi-admin-password'})).data.token;
  const pick={innings:1,over:1,bucket:'0-5'};
  const race=await Promise.all([req(a,'POST','/matches/demo/predictions',pick,fan),req(b,'POST','/matches/demo/predictions',pick,fan)]);
  assert.deepEqual(race.map(r=>r.status).sort(),[201,409]);
  const times=new Map(),latencies=[];
  const record=d=>{if(d.type==='ball')latencies.push(performance.now()-times.get(d.seq));};
  sockets.push(...await Promise.all(Array.from({length:50},(_,i)=>makeSocket(i%2?a:b,0,record))));
  for(let i=1;i<=6;i++){times.set(i,performance.now());assert.equal((await req(i%2?a:b,'POST','/matches/demo/simulate',{outcome:'0'},admin)).status,200);}
  await until(()=>sockets.every(s=>s.events.filter(e=>e.type==='ball').length===6),1000);
  for(const s of sockets)assert.deepEqual(s.events.filter(e=>e.type==='ball').map(e=>e.seq),[1,2,3,4,5,6]);
  console.log("Maximum latency:", Math.max(...latencies), "ms");
console.log(
  "Deliveries exceeding 1 second:",
  latencies.filter(x => x >= 1000)
);
  assert.equal(latencies.length,300);assert.ok(latencies.every(x=>x<1000));
  assert.equal((await req(b,'GET','/matches/demo/leaderboard')).data.leaderboard[0].points,10);
  assert.equal((await req(a,'POST','/matches/demo/chat',{text:'Go India!'},fan)).status,201);
  await until(()=>sockets.every(s=>s.events.some(e=>e.type==='chat')),1000);
  sockets[0].socket.close();
  await req(a,'POST','/matches/demo/simulate',{outcome:'4'},admin);
  await req(b,'POST','/matches/demo/simulate',{outcome:'1'},admin);
  const reconnected=await makeSocket(a,6);sockets.push(reconnected);
  await req(b,'POST','/matches/demo/simulate',{outcome:'2'},admin);
  await until(()=>reconnected.events.filter(e=>e.type==='ball').length>=3);
  assert.deepEqual(reconnected.events.filter(e=>e.type==='ball').map(e=>e.seq),[7,8,9]);
  const status=(await req(b,'GET','/system/status')).data.realtime;
  assert.ok(status.received>0);assert.ok(status.published>0);
  console.log(kind+': 2 Node processes, 50 clients, 300 delivery observations; max '+Math.max(...latencies.slice(0,300)).toFixed(2)+' ms');
}
test('two independent Node processes share predictions, auth, chat and replay through RESP Pub/Sub (protocol harness)',async t=>{
  const redis=await protocolHarness();try{await exercise(t,redis.url,'RESP harness');assert.ok(redis.count>0);}finally{await redis.close();}
});
test('real Redis integration — run with REDIS_TEST_URL against Redis 7', {skip:!process.env.REDIS_TEST_URL},async t=>{
  await exercise(t,process.env.REDIS_TEST_URL,'Real Redis');
});
test('shared simulator has one clock; failover and missed Redis notifications recover through outbox',async()=>{
  const redis=await protocolHarness(),dir=await mkdtemp(join(tmpdir(),'kb-clock-')),dbPath=join(dir,'shared.sqlite');
  let a,b,ws;
  try{
    a=await createApp({dbPath,redisUrl:redis.url,intervalMs:150});b=await createApp({dbPath,redisUrl:redis.url,intervalMs:150});
    a.server.listen(0,'127.0.0.1');b.server.listen(0,'127.0.0.1');await Promise.all([once(a.server,'listening'),once(b.server,'listening')]);
    await until(()=>a.events.redis.ready&&b.events.redis.ready);
    redis.setDrop(true);
    ws=await makeSocket({base:'http://127.0.0.1:'+b.server.address().port},0);
    await until(()=>ws.events.filter(e=>e.type==='ball').length>=3,1200);
    const rows=b.db.prepare('SELECT created_at FROM balls ORDER BY seq').all();
    for(let i=1;i<rows.length;i++)assert.ok(rows[i].created_at-rows[i-1].created_at>=150,'two simulators generated duplicate ticks');
    await a.close();a=null;const before=b.match().lastSeq;await until(()=>b.match().lastSeq>=before+2,1000);
    assert.ok(b.match().lastSeq>before);console.log('Shared clock + Redis-message-loss fallback verified.');
  }finally{ws?.socket.close();if(a)await a.close();if(b)await b.close();await redis.close();await rm(dir,{recursive:true,force:true});}
});
