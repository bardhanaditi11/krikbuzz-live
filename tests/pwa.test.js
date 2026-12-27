import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import vm from 'node:vm';
import {readSnapshot,writeSnapshot,sequenceStatus} from '../public/snapshot.js';
import {applyBall,startInnings} from '../src/cricket.js';
test('last stored scorecard and cursor survive offline reload; deduplicate or detect delivery gaps',()=>{
  const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
  const ball=applyBall(startInnings(),'4',1),match={score:ball.score,lastSeq:1,predictionTarget:ball.predictionTarget};
  assert.equal(readSnapshot(storage),null);assert.equal(writeSnapshot(storage,match,[ball],1),true);
  const snapshot=readSnapshot(storage);assert.equal(snapshot.match.score.runs,4);assert.equal(snapshot.match.score.batters[0].runs,4);assert.equal(snapshot.lastSeq,1);
  assert.equal(sequenceStatus(1,1),'duplicate');assert.equal(sequenceStatus(1,2),'next');assert.equal(sequenceStatus(1,3),'gap');
  assert.equal(readSnapshot({getItem:()=>'{invalid'}),null);
});
test('service worker caches all real shell assets, serves offline navigation, and handles push/click',async()=>{
  const code=await readFile(new URL('../public/sw.js',import.meta.url),'utf8'),listeners={},cache=new Map(),notifications=[],opened=[];
  const self={addEventListener:(name,fn)=>listeners[name]=fn,skipWaiting:async()=>{},clients:{claim:async()=>{}},registration:{showNotification:async(title,options)=>notifications.push({title,options})}};
  const mockCache={addAll:async assets=>{for(const path of assets){await access(new URL('../public'+(path==='/'?'/index.html':path),import.meta.url));cache.set(path,'cached:'+path);}}};
  const caches={open:async()=>mockCache,keys:async()=>['krikbuzz-shell-v1'],delete:async()=>true,match:async request=>cache.get(typeof request==='string'?request:new URL(request.url).pathname)};
  const clients={matchAll:async()=>[],openWindow:async url=>opened.push(url)};
  vm.runInNewContext(code,{self,caches,clients,URL,location:{origin:'https://krikbuzz.test'},fetch:async()=>{throw Error('offline');}});
  let promise;listeners.install({waitUntil:p=>promise=p});await promise;
  assert.equal(cache.has('/snapshot.js'),true);
  listeners.fetch({request:{method:'GET',mode:'navigate',url:'https://krikbuzz.test/'},respondWith:p=>promise=p});assert.equal(await promise,'cached:/');
  let intercepted=false;listeners.fetch({request:{method:'GET',url:'https://krikbuzz.test/api/auth/me'},respondWith:()=>intercepted=true});assert.equal(intercepted,false);
  listeners.push({data:{json:()=>({title:'Wicket!',body:'Batter out.',tag:'wicket-42'})},waitUntil:p=>promise=p});await promise;
  assert.equal(notifications[0].title,'Wicket!');assert.equal(notifications[0].options.tag,'wicket-42');
  listeners.notificationclick({notification:{close:()=>{}},waitUntil:p=>promise=p});await promise;assert.deepEqual(opened,['/']);
});
test('HTML controls match JS IDs, install manifest icons exist, user can access required panels',async()=>{
  const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8'),js=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);assert.equal(ids.length,new Set(ids).size);
  for(const ref of js.matchAll(/\$\('([^']+)'\)/g))assert.ok(ids.includes(ref[1]),'Missing element '+ref[1]);
  for(const id of ['panel-live','panel-scorecard','panel-leaderboard','panel-chat','push-btn','voice-btn','innings-summary','install-btn'])assert.ok(ids.includes(id),id);
  assert.match(html,/name="viewport"/);assert.match(html,/aria-label="Speak your question"/);
  const manifest=JSON.parse(await readFile(new URL('../public/manifest.webmanifest',import.meta.url),'utf8'));
  assert.ok(manifest.icons.some(i=>i.sizes==='192x192'));assert.ok(manifest.icons.some(i=>i.sizes==='512x512'));
  for(const icon of manifest.icons)await access(new URL('../public'+icon.src,import.meta.url));
});
