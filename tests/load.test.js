import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';
import {createApp} from '../src/server.js';
test('50 simultaneous fans receive each ball in order in under 1000ms, plus reconnect catch-up',async t=>{
  const app=await createApp({dbPath:':memory:',intervalMs:0,seed:false});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const url='ws://127.0.0.1:'+app.server.address().port+'/ws?matchId=demo';
  const sent=new Map(),clients=[];
  const make=async since=>{const messages=[],latencies=[];const socket=new WebSocket(url+'&since='+since);socket.addEventListener('message',({data})=>{const ball=JSON.parse(data);if(ball.type==='ball'){messages.push(ball.seq);if(sent.has(ball.seq))latencies.push(performance.now()-sent.get(ball.seq));}});await once(socket,'open');return {socket,messages,latencies};};
  clients.push(...await Promise.all(Array.from({length:50},()=>make(0))));
  t.after(()=>clients.forEach(c=>c.socket.close()));
  for(let i=1;i<=6;i++){sent.set(i,performance.now());app.addBall(i===2?'WD':'1');await new Promise(r=>setTimeout(r,20));}
  const deadline=performance.now()+1000;while(clients.some(c=>c.messages.length<6)&&performance.now()<deadline)await new Promise(r=>setTimeout(r,5));
  for(const c of clients){assert.deepEqual(c.messages,[1,2,3,4,5,6]);assert.ok(c.latencies.every(x=>x<1000));}
  const worst=Math.max(...clients.flatMap(c=>c.latencies));console.log('50-client fan-out worst latency: '+worst.toFixed(2)+' ms');
  clients[0].socket.close();app.addBall('W');app.addBall('6');const restored=await make(6);app.addBall('0');await new Promise(r=>setTimeout(r,50));assert.deepEqual(restored.messages,[7,8,9]);restored.socket.close();
});
