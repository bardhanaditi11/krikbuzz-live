// Read-only evaluation against the actual deployed endpoint.
import assert from 'node:assert/strict';
import {once} from 'node:events';
const base=process.argv[2];
if(!base)throw Error('Usage: npm run test:public -- https://your-deployed-host');
const url=new URL(base);assert.ok(['https:','http:'].includes(url.protocol));
const health=await fetch(new URL('/api/health',url));assert.deepEqual(await health.json(),{status:'ok'});
const snapshot=(await (await fetch(new URL('/api/matches',url))).json()).matches.find(x=>x.id==='demo');
const since=snapshot.lastSeq,wsUrl=new URL('/ws',url);wsUrl.protocol=url.protocol==='https:'?'wss:':'ws:';wsUrl.searchParams.set('matchId','demo');wsUrl.searchParams.set('since',since);
const clients=[];
try{
  await Promise.all(Array.from({length:50},async()=>{
    const received=[],socket=new WebSocket(wsUrl),client={socket,received,ready:null};clients.push(client);
    socket.addEventListener('message',e=>{const d=JSON.parse(e.data);if(d.type==='ready')client.ready=d.lastSeq;if(d.type==='ball')received.push({seq:d.seq,serverTimestamp:d.timestamp,received:Date.now()});});
    await once(socket,'open',{signal:AbortSignal.timeout(10000)});
  }));
  const readyDeadline=Date.now()+10000;while(clients.some(c=>c.ready===null)&&Date.now()<readyDeadline)await new Promise(r=>setTimeout(r,10));
  assert.ok(clients.every(c=>c.ready!==null),'All clients must complete replay');
  const first=Math.max(...clients.map(c=>c.ready))+1;
  const sample=c=>c.received.filter(b=>b.seq>=first).slice(0,5);
  const deadline=Date.now()+20000;while(clients.some(c=>sample(c).length<5)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
  const expected=Array.from({length:5},(_,i)=>first+i);
  for(const c of clients)assert.deepEqual(sample(c).map(b=>b.seq),expected);
  const observations=clients.flatMap(sample);
  const max=Math.max(...observations.map(b=>b.received-b.serverTimestamp));
  // UTC clock skew between client/host affects absolute timestamp latency.
  console.log('50 clients, '+observations.length+' observations; max server timestamp-to-client arrival '+max+' ms (requires synchronized clocks)');
  assert.ok(max<1000,'Delivery exceeded one second; check clock synchronization and actual latency.');
}finally{for(const c of clients)c.socket.close();}
