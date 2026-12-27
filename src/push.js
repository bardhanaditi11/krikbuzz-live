// RFC 8291 aes128gcm Web Push payload and RFC 8292 VAPID.
// Subscription endpoints are restricted to known browser push services.
import {createECDH,createPrivateKey,createCipheriv,hkdfSync,randomBytes,sign} from 'node:crypto';
import {transaction} from './db.js';
const B64=b=>Buffer.from(b).toString('base64url'),from=s=>Buffer.from(s,'base64url');
export function validEndpoint(endpoint){
  try{const u=new URL(endpoint);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&endpoint.length<=2048&&(
    u.hostname==='fcm.googleapis.com'||u.hostname==='android.googleapis.com'||u.hostname==='web.push.apple.com'||u.hostname.endsWith('.push.apple.com')||
    u.hostname==='updates.push.services.mozilla.com'||u.hostname.endsWith('.push.services.mozilla.com')||
    u.hostname.endsWith('.notify.windows.com')||u.hostname.endsWith('.push.windows.com')
  );}catch{return false;}
}
export function validSubscription(sub){
  if(!sub||typeof sub.endpoint!=='string'||!validEndpoint(sub.endpoint)||typeof sub.keys?.p256dh!=='string'||typeof sub.keys?.auth!=='string')return false;
  try{const key=from(sub.keys.p256dh),auth=from(sub.keys.auth);if(key.length!==65||key[0]!==4||auth.length!==16)return false;const ec=createECDH('prime256v1');ec.generateKeys();ec.computeSecret(key);return true;}catch{return false;}
}
export function vapidKeys(db){
  return transaction(db,()=>{
    const prior=db.prepare("SELECT value FROM settings WHERE key='vapid_keys'").get();if(prior)return JSON.parse(prior.value);
    const ec=createECDH('prime256v1');ec.generateKeys();
    const keys={publicKey:B64(ec.getPublicKey()),privateKey:B64(ec.getPrivateKey().length===32?ec.getPrivateKey():Buffer.concat([Buffer.alloc(32-ec.getPrivateKey().length),ec.getPrivateKey()]))};
    db.prepare("INSERT INTO settings VALUES ('vapid_keys',?)").run(JSON.stringify(keys));return keys;
  });
}
export function encryptPush(subscription,payload){
  const peer=from(subscription.p256dh??subscription.keys.p256dh),auth=from(subscription.auth??subscription.keys.auth);
  const ec=createECDH('prime256v1');ec.generateKeys();const sender=ec.getPublicKey(),secret=ec.computeSecret(peer),salt=randomBytes(16);
  const keyMaterial=Buffer.from(hkdfSync('sha256',secret,auth,Buffer.concat([Buffer.from('WebPush: info\0'),peer,sender]),32));
  const key=Buffer.from(hkdfSync('sha256',keyMaterial,salt,Buffer.from('Content-Encoding: aes128gcm\0'),16));
  const nonce=Buffer.from(hkdfSync('sha256',keyMaterial,salt,Buffer.from('Content-Encoding: nonce\0'),12));
  const plain=Buffer.concat([Buffer.from(JSON.stringify(payload)),Buffer.from([2])]);if(plain.length>3993)throw Error('Push payload too large');
  const cipher=createCipheriv('aes-128-gcm',key,nonce);const ciphertext=Buffer.concat([cipher.update(plain),cipher.final(),cipher.getAuthTag()]);
  const header=Buffer.alloc(21);salt.copy(header);header.writeUInt32BE(4096,16);header[20]=sender.length;
  return Buffer.concat([header,sender,ciphertext]);
}
export function vapidAuthorization(endpoint,keys,subject='mailto:notifications@example.invalid',now=Date.now()){
  const pub=from(keys.publicKey);
  const jwtHeader=B64(JSON.stringify({typ:'JWT',alg:'ES256'})),jwtClaims=B64(JSON.stringify({aud:new URL(endpoint).origin,exp:Math.floor(now/1000)+43200,sub:subject}));
  const privateKey=createPrivateKey({key:{kty:'EC',crv:'P-256',x:B64(pub.subarray(1,33)),y:B64(pub.subarray(33,65)),d:keys.privateKey},format:'jwk'});
  const unsigned=jwtHeader+'.'+jwtClaims;
  const signature=sign('sha256',Buffer.from(unsigned),{key:privateKey,dsaEncoding:'ieee-p1363'});
  return 'vapid t='+unsigned+'.'+B64(signature)+', k='+keys.publicKey;
}
export async function sendPush(subscription,payload,keys,{fetcher=fetch,subject=process.env.VAPID_SUBJECT||'mailto:notifications@example.invalid'}={}){
  if(!validEndpoint(subscription.endpoint))return {status:400};
  const encrypted=encryptPush(subscription,payload);
  const response=await fetcher(subscription.endpoint,{method:'POST',redirect:'error',headers:{
    Authorization:vapidAuthorization(subscription.endpoint,keys,subject),'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream',TTL:'120',Urgency:'high'
  },body:encrypted,signal:AbortSignal.timeout(6000)});
  return {status:response.status};
}
export function wicketPayload(ball){return {title:'Wicket! '+ball.score.team,body:ball.batter+' is out · '+ball.score.runs+'/'+ball.score.wickets+' ('+ball.score.overs+')',url:'/',tag:'wicket-'+ball.seq,seq:ball.seq};}
