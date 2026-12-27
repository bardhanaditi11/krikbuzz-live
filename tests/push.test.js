import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,randomBytes,hkdfSync,createDecipheriv,createPublicKey,verify} from 'node:crypto';
import {once} from 'node:events';
import {createApp} from '../src/server.js';
import {encryptPush,vapidKeys,vapidAuthorization,validSubscription,sendPush} from '../src/push.js';
import {openDb} from '../src/db.js';
const peer=createECDH('prime256v1');peer.generateKeys();const auth=randomBytes(16);
const sub={endpoint:'https://fcm.googleapis.com/fcm/send/test-subscription',keys:{p256dh:peer.getPublicKey().toString('base64url'),auth:auth.toString('base64url')}};
function decrypt(body){
  const salt=body.subarray(0,16),rs=body.readUInt32BE(16),size=body[20],sender=body.subarray(21,21+size),record=body.subarray(21+size);
  assert.equal(rs,4096);assert.equal(size,65);
  const material=Buffer.from(hkdfSync('sha256',peer.computeSecret(sender),auth,Buffer.concat([Buffer.from('WebPush: info\0'),peer.getPublicKey(),sender]),32));
  const key=Buffer.from(hkdfSync('sha256',material,salt,Buffer.from('Content-Encoding: aes128gcm\0'),16));
  const nonce=Buffer.from(hkdfSync('sha256',material,salt,Buffer.from('Content-Encoding: nonce\0'),12));
  const decipher=createDecipheriv('aes-128-gcm',key,nonce);decipher.setAuthTag(record.subarray(-16));
  const plain=Buffer.concat([decipher.update(record.subarray(0,-16)),decipher.final()]);assert.equal(plain.at(-1),2);return JSON.parse(plain.subarray(0,-1));
}
test('Web Push payload decrypts and ES256 VAPID signature verifies',async()=>{
  const db=openDb(':memory:');const keys=vapidKeys(db);assert.deepEqual(vapidKeys(db),keys);
  assert.equal(validSubscription(sub),true);assert.equal(validSubscription({...sub,endpoint:'https://127.0.0.1/secret'}),false);
  const payload={title:'Wicket!',seq:12,tag:'wicket-12',url:'/'};
  assert.deepEqual(decrypt(encryptPush(sub,payload)),payload);
  const authorization=vapidAuthorization(sub.endpoint,keys,'mailto:test@example.com');
  const jwt=authorization.match(/t=([^,]+)/)[1],parts=jwt.split('.');
  const claims=JSON.parse(Buffer.from(parts[1],'base64url'));assert.equal(claims.aud,'https://fcm.googleapis.com');
  const pub=Buffer.from(keys.publicKey,'base64url');
  const pubKey=createPublicKey({key:{kty:'EC',crv:'P-256',x:pub.subarray(1,33).toString('base64url'),y:pub.subarray(33).toString('base64url')},format:'jwk'});
  assert.equal(verify('sha256',Buffer.from(parts[0]+'.'+parts[1]),{key:pubKey,dsaEncoding:'ieee-p1363'},Buffer.from(parts[2],'base64url')),true);
  let called=false;const response=await sendPush(sub,payload,keys,{fetcher:async(url,options)=>{called=true;assert.equal(url,sub.endpoint);assert.equal(options.headers['Content-Encoding'],'aes128gcm');assert.deepEqual(decrypt(options.body),payload);return {status:201};}});
  assert.equal(response.status,201);assert.equal(called,true);db.close();
});
test('subscribed fan receives a wicket push job without any open WebSocket; no ordinary-ball notification',async t=>{
  const deliveries=[];
  const app=await createApp({dbPath:':memory:',intervalMs:0,pushSender:async(s,p,k)=>{deliveries.push({s,p,k});return {status:201};}});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');t.after(()=>app.close());
  const base='http://127.0.0.1:'+app.server.address().port;
  const req=(path,d)=>fetch(base+'/api'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});
  assert.equal((await req('/push/subscribe',sub)).status,201);app.addBall('4');
  await new Promise(r=>setTimeout(r,30));assert.equal(deliveries.length,0);
  const wicket=app.addBall('W');const deadline=Date.now()+1000;while(deliveries.length===0&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
  assert.equal(deliveries.length,1);assert.equal(deliveries[0].p.seq,wicket.seq);assert.equal(deliveries[0].p.tag,'wicket-'+wicket.seq);
  assert.equal((await req('/push/unsubscribe',{endpoint:sub.endpoint,auth:sub.keys.auth})).status,200);
  app.addBall('W');await new Promise(r=>setTimeout(r,30));assert.equal(deliveries.length,1);
});
