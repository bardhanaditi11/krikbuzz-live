import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openDb,transaction,decodeBall} from './db.js';
import {TEAMS,BUCKETS,startInnings,predictionTarget,applyBall,randomOutcome,commentaryFor,predictionScore} from './cricket.js';
import {answerQuestion,moderate,aiMode,configured,fallbackSummary} from './ai.js';
import {createUser,checkPassword,hashPassword,session,authenticate,revokeSession} from './auth.js';
import {Hub} from './ws.js';
import {Events,event} from './events.js';
import {Jobs,enqueue} from './jobs.js';
import {vapidKeys,validSubscription,validEndpoint} from './push.js';

const PUBLIC=fileURLToPath(new URL('../public/',import.meta.url));
const httpError=(status,message)=>Object.assign(new Error(message),{status});
const json=(res,status,body)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));};
async function body(req){
  let n=0;const chunks=[];
  for await(const chunk of req){n+=chunk.length;if(n>16*1024)throw httpError(413,'Payload too large');chunks.push(chunk);}
  try{const value=JSON.parse(Buffer.concat(chunks).toString()||'{}');if(!value||typeof value!=='object'||Array.isArray(value))throw Error();return value;}catch{throw httpError(400,'Invalid JSON body');}
}
const cleanEmail=v=>typeof v==='string'?v.trim().toLowerCase():'';
function validCred(email,password){return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)&&email.length<=254&&typeof password==='string'&&password.length>=8&&password.length<=128;}
const seqParam=v=>{if(v===null)return 0;if(!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v)))throw httpError(400,'since must be a non-negative integer');return Number(v);};
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'};
export async function createApp({dbPath=process.env.DB_PATH||'./data/krikbuzz.sqlite',intervalMs=Number(process.env.BALL_INTERVAL_MS||2500),seed=false,redisUrl=process.env.REDIS_URL||'',pollMs=100,pushSender}={}){
  const db=openDb(dbPath),hub=new Hub();
  const getState=()=>{
    const row=db.prepare("SELECT * FROM balls WHERE match_id='demo' ORDER BY seq DESC LIMIT 1").get();
    return {state:row?decodeBall(row).score:startInnings(),seq:row?.seq??0};
  };
  const keys=vapidKeys(db);
  const events=new Events(db,hub,redisUrl,{pollMs,channel:process.env.REDIS_CHANNEL||'krikbuzz:events'});
  const jobs=new Jobs(db,events,keys,{pushSender});
  const dummyHash=await hashPassword('dummy-password-never-valid');
  if(process.env.ADMIN_EMAIL&&process.env.ADMIN_PASSWORD){
    const email=cleanEmail(process.env.ADMIN_EMAIL);
    if(!validCred(email,process.env.ADMIN_PASSWORD))throw Error('Invalid admin credentials');
    const existing=db.prepare('SELECT role FROM users WHERE email=?').get(email);
    if(!existing){
      try{await createUser(db,{email,password:process.env.ADMIN_PASSWORD,name:'Match Admin',role:'admin'});}
      catch(e){if(!String(e.message).includes('UNIQUE')||db.prepare('SELECT role FROM users WHERE email=?').get(email)?.role!=='admin')throw e;}
    }else if(existing.role!=='admin')throw Error('Admin email is already registered as a fan');
  }
  function leaderboard(){
    return db.prepare(`SELECT u.id AS userId,u.name,COALESCE(SUM(p.points),0) AS points,
      SUM(CASE WHEN p.status='scored' THEN 1 ELSE 0 END) AS predictions,
      SUM(CASE WHEN p.points=10 THEN 1 ELSE 0 END) AS correct
      FROM predictions p JOIN users u ON u.id=p.user_id WHERE p.match_id='demo'
      GROUP BY u.id ORDER BY points DESC,correct DESC,u.name COLLATE NOCASE,u.id LIMIT 100`).all().map((r,i)=>({...r,rank:i+1}));
  }
  function summaries(){return db.prepare('SELECT * FROM innings_summaries ORDER BY innings DESC LIMIT 10').all().map(r=>({innings:r.innings,seq:r.seq,source:r.source,highlights:JSON.parse(r.highlights)}));}
  function match(){const {state,seq}=getState();return {id:'demo',name:'India vs Australia',status:'live',format:'T20',venue:'Demo Arena · simulation',teams:TEAMS.map(({code,name})=>({code,name})),score:state,lastSeq:seq,predictionTarget:predictionTarget(state),aiMode:aiMode(),latestSummary:summaries()[0]??null};}
  function listBalls(since,limit=undefined){return (limit===undefined?db.prepare("SELECT * FROM balls WHERE match_id='demo' AND seq>? ORDER BY seq").all(since):db.prepare("SELECT * FROM balls WHERE match_id='demo' AND seq>? ORDER BY seq LIMIT ?").all(since,limit)).map(decodeBall);}
  // Must be called in the BEGIN IMMEDIATE transaction. Both instances read the
  // same latest state, allocate one sequence, settle predictions and write outbox.
  function commitBall(outcome,enrich,now=Date.now()){
    const {state,seq}=getState(),ball=applyBall(state,outcome,seq+1,now);
    const commentary=commentaryFor(ball),payload={...ball,commentary,commentarySource:'template'};
    db.prepare('INSERT INTO balls(seq,match_id,innings,over,body,commentary,commentary_source,created_at) VALUES (?,?,?,?,?,?,?,?)').run(ball.seq,'demo',ball.innings,ball.over,JSON.stringify(ball),commentary,'template',ball.timestamp);
    if(ball.settledOver){
      const a=ball.settledOver;
      const pending=db.prepare("SELECT user_id,bucket FROM predictions WHERE match_id='demo' AND innings=? AND over=? AND status='pending'").all(a.innings,a.over);
      const update=db.prepare("UPDATE predictions SET status='scored',points=?,actual=? WHERE user_id=? AND match_id='demo' AND innings=? AND over=? AND status='pending'");
      for(const p of pending)update.run(predictionScore(p.bucket,a.bucket),a.bucket,p.user_id,a.innings,a.over);
    }
    if(ball.score.finished)db.prepare("UPDATE predictions SET status='void',points=0 WHERE match_id='demo' AND innings=? AND status='pending'").run(ball.innings);
    event(db,payload);
    if(ball.settledOver)event(db,{type:'leaderboard',matchId:'demo',leaderboard:leaderboard()});
    if(ball.score.finished){
      const highlights=fallbackSummary(ball.score);
      db.prepare('INSERT INTO innings_summaries VALUES (?,?,?,?)').run(ball.innings,JSON.stringify(highlights),'template',ball.seq);
      event(db,{type:'innings_summary',matchId:'demo',innings:ball.innings,seq:ball.seq,highlights,source:'template'});
      if(enrich)enqueue(db,'summary',ball.seq);
    }
    if(enrich)enqueue(db,'commentary',ball.seq);
    if(ball.wicket)enqueue(db,'push',ball.seq);
    return payload;
  }
  function afterCommit(){events.notify();jobs.pump();}
  function addBall(outcome=randomOutcome(),enrich=true){
    const ball=transaction(db,()=>commitBall(outcome,enrich));afterCommit();return ball;
  }
  if(seed){
    transaction(db,()=>{if(getState().seq===0)for(const result of ['1','4','0','1','6','0','2','1','4','WD','1','0','1','4','W','0','1','2','6','1','0','4','1','1','0','2','1','4'])commitBall(result,true);});
    afterCommit();
  }
  function tick(){
    const now=Date.now();
    const generated=transaction(db,()=>{
      const previous=Number(db.prepare("SELECT value FROM settings WHERE key='last_auto_at'").get()?.value??0);
      if(now-previous<intervalMs)return false;
      db.prepare("INSERT INTO settings VALUES ('last_auto_at',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(now));
      commitBall(randomOutcome(),true,now);return true;
    });
    if(generated)afterCommit();
  }
  function throttle(key,max,windowMs){
    const now=Date.now();
    transaction(db,()=>{
      db.prepare('DELETE FROM request_limits WHERE at<=?').run(now-Math.max(windowMs,60000));
      if(db.prepare('SELECT COUNT(*) AS n FROM request_limits WHERE key=? AND at>?').get(key,now-windowMs).n>=max)throw httpError(429,'Too many requests. Try again shortly.');
      db.prepare('INSERT INTO request_limits VALUES (?,?)').run(key,now);
    });
  }
  const requireUser=req=>{const user=authenticate(db,req);if(!user)throw httpError(401,'Please sign in');return user;};
  const chatHistory=()=>db.prepare("SELECT c.id,c.match_id AS matchId,c.user_id AS userId,u.name,c.text,c.created_at AS timestamp FROM chat c JOIN users u ON u.id=c.user_id WHERE c.match_id='demo' ORDER BY c.id DESC LIMIT 100").all().reverse();
  const server=http.createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://localhost'),path=url.pathname,m=req.method;
      const ip=process.env.TRUST_PROXY==='true'&&typeof req.headers['x-real-ip']==='string'?req.headers['x-real-ip'].slice(0,80):req.socket.remoteAddress??'unknown';
      if(path==='/api/health'&&m==='GET')return json(res,200,{status:'ok'});
      if(path==='/api/system/status'&&m==='GET')return json(res,200,{realtime:events.status(),ai:{configured:configured(),mode:aiMode()},jobs:jobs.status(),push:{subscriptions:db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get().n,sent:db.prepare("SELECT COUNT(*) AS n FROM push_deliveries WHERE status='sent'").get().n}});
      if(path==='/api/push/key'&&m==='GET')return json(res,200,{publicKey:keys.publicKey});
      if(path==='/api/push/subscribe'&&m==='POST'){
        throttle('push:'+ip,20,60000);
        const d=await body(req);if(!validSubscription(d))throw httpError(400,'Invalid push subscription');
        db.prepare('INSERT INTO push_subscriptions VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh,auth=excluded.auth').run(d.endpoint,d.keys.p256dh,d.keys.auth,Date.now());
        return json(res,201,{subscribed:true});
      }
      if(path==='/api/push/unsubscribe'&&m==='POST'){
        throttle('push:'+ip,20,60000);const d=await body(req);
        if(typeof d.endpoint!=='string'||!validEndpoint(d.endpoint)||typeof d.auth!=='string')throw httpError(400,'Invalid push subscription');
        db.prepare('DELETE FROM push_subscriptions WHERE endpoint=? AND auth=?').run(d.endpoint,d.auth);return json(res,200,{subscribed:false});
      }
      if(path==='/api/auth/signup'&&m==='POST'){
        throttle('auth:'+ip,20,60000);
        const data=await body(req),email=cleanEmail(data.email),name=typeof data.name==='string'?data.name.trim():'';
        if(!validCred(email,data.password)||name.length<1||name.length>60)throw httpError(400,'Use a valid email, a name (1–60 characters), and password (8–128 characters).');
        if(db.prepare('SELECT id FROM users WHERE email=?').get(email))throw httpError(409,'Email already registered');
        let user;
        try{user=await createUser(db,{email,password:data.password,name});}catch(e){if(String(e.message).includes('UNIQUE'))throw httpError(409,'Email already registered');throw e;}
        return json(res,201,session(db,user));
      }
      if(path==='/api/auth/login'&&m==='POST'){
        throttle('auth:'+ip,20,60000);
        const data=await body(req),email=cleanEmail(data.email);
        if(!validCred(email,data.password))throw httpError(401,'Invalid email or password');
        const user=db.prepare('SELECT * FROM users WHERE email=?').get(email);
        const valid=await checkPassword(data.password,user?.password_hash??dummyHash);
        if(!user||!valid)throw httpError(401,'Invalid email or password');
        return json(res,200,session(db,user));
      }
      if(path==='/api/auth/me'&&m==='GET'){const {id,email,name,role}=requireUser(req);return json(res,200,{user:{id,email,name,role}});}
      if(path==='/api/auth/logout'&&m==='POST'){requireUser(req);revokeSession(db,req);return json(res,200,{ok:true});}
      if(path==='/api/matches'&&m==='GET')return json(res,200,{matches:[match()]});
      const parts=path.match(/^\/api\/matches\/([^/]+)(?:\/([^/]+))?$/);
      if(parts){
        if(parts[1]!=='demo')throw httpError(404,'Match not found');
        const action=parts[2];
        if(!action&&m==='GET')return json(res,200,{match:match()});
        if(action==='balls'&&m==='GET'){
          const since=seqParam(url.searchParams.get('since'));
          const watermark=getState().seq;const balls=db.prepare("SELECT * FROM balls WHERE match_id='demo' AND seq>? AND seq<=? ORDER BY seq").all(since,watermark).map(decodeBall);return json(res,200,{balls,lastSeq:watermark});
        }
        if(action==='summaries'&&m==='GET')return json(res,200,{summaries:summaries()});
        if(action==='leaderboard'&&m==='GET')return json(res,200,{leaderboard:leaderboard()});
        if(action==='predictions'&&m==='GET'){
          const u=requireUser(req);
          return json(res,200,{predictions:db.prepare("SELECT innings,over,bucket,status,points,actual FROM predictions WHERE user_id=? AND match_id='demo' ORDER BY innings DESC,over DESC LIMIT 100").all(u.id),target:predictionTarget(getState().state)});
        }
        if(action==='predictions'&&m==='POST'){
          const user=requireUser(req),d=await body(req);
          if(!Number.isInteger(d.innings)||d.innings<1||!Number.isInteger(d.over)||d.over<1||d.over>20||!BUCKETS.includes(d.bucket))throw httpError(400,'Invalid innings, over or bucket');
          transaction(db,()=>{
            const target=predictionTarget(getState().state);
            if(d.innings!==target.innings||d.over!==target.over)throw httpError(409,'This over is locked or is not the next prediction window');
            try{db.prepare("INSERT INTO predictions(user_id,match_id,innings,over,bucket,created_at) VALUES (?,'demo',?,?,?,?)").run(user.id,d.innings,d.over,d.bucket,Date.now());}
            catch(e){if(String(e.message).includes('UNIQUE'))throw httpError(409,'You already predicted this over');throw e;}
          });
          return json(res,201,{prediction:{innings:d.innings,over:d.over,bucket:d.bucket,status:'pending'}});
        }
        if(action==='chat'&&m==='GET')return json(res,200,{messages:chatHistory()});
        if(action==='chat'&&m==='POST'){
          const user=requireUser(req),d=await body(req),message=typeof d.text==='string'?d.text.trim():'';
          if(!message||message.length>300)throw httpError(400,'Enter 1–300 characters');
          // Reserve rate allowance BEFORE asynchronous moderation, including rejected attempts.
          const now=Date.now();
          transaction(db,()=>{
            db.prepare('DELETE FROM chat_attempts WHERE created_at<=?').run(now-10000);
            if(db.prepare('SELECT COUNT(*) AS n FROM chat_attempts WHERE user_id=?').get(user.id).n>=5)throw httpError(429,'Slow down: 5 messages per 10 seconds.');
            db.prepare('INSERT INTO chat_attempts VALUES (?,?)').run(user.id,now);
          });
          const moderation=await moderate(message);
          if(moderation.source==='unavailable')throw httpError(503,'AI moderation temporarily unavailable. Please try again.');
          if(!moderation.allowed)throw httpError(422,'Message blocked by moderation. Keep the chat respectful.');
          const msg=transaction(db,()=>{
            const timestamp=Date.now();
            const row=db.prepare("INSERT INTO chat(match_id,user_id,text,created_at) VALUES ('demo',?,?,?)").run(user.id,message,timestamp);
            const msg={id:Number(row.lastInsertRowid),matchId:'demo',userId:user.id,name:user.name,text:message,timestamp};
            event(db,{type:'chat',message:msg});return msg;
          });
          events.notify();return json(res,201,{message:msg,moderationSource:moderation.source});
        }
        if(action==='ask'&&m==='POST'){
          throttle('ask:'+ip,30,60000);
          const d=await body(req),q=typeof d.question==='string'?d.question.trim():'';
          if(!q||q.length>400)throw httpError(400,'Enter a question (1–400 characters)');
          const {state:snapshot,seq:asOfSeq}=getState();
          const prior=snapshot.innings%2===0?db.prepare('SELECT * FROM balls WHERE innings=? AND seq<=? ORDER BY seq DESC LIMIT 1').get(snapshot.innings-1,asOfSeq):null;
          const answer=await answerQuestion(q,snapshot,{previous:prior?decodeBall(prior).score:null});
          return json(res,200,{answer,asOfSeq});
        }
        if(action==='simulate'&&m==='POST'){
          const user=requireUser(req);if(user.role!=='admin')throw httpError(403,'Admin role required');
          throttle('simulate:'+user.id,60,60000);const d=await body(req);
          if(d.outcome!==undefined&&!['WD','NB','W','0','1','2','3','4','6'].includes(String(d.outcome)))throw httpError(400,'Invalid outcome');
          return json(res,200,{ball:addBall(d.outcome===undefined?undefined:String(d.outcome))});
        }
        throw httpError(404,'Endpoint not found');
      }
      if(path.startsWith('/api/')||m!=='GET')throw httpError(404,'Endpoint not found');
      const rel=path==='/'?'index.html':path.slice(1);
      const location=resolve(PUBLIC,rel);
      if(!location.startsWith(PUBLIC))throw httpError(404,'Not found');
      const data=await readFile(location).catch(()=>{throw httpError(404,'Not found');});
      res.writeHead(200,{'Content-Type':MIME[extname(location)]||'application/octet-stream','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; manifest-src 'self'"});res.end(data);
    }catch(e){if(!res.headersSent)json(res,e.status||500,{error:e.status?e.message:'Internal server error'});if(!e.status)console.error(e);}
  });
  server.requestTimeout=15000;server.headersTimeout=10000;
  server.on('upgrade',(req,socket,head)=>{
    try{const url=new URL(req.url,'http://localhost');if(url.pathname!=='/ws'||url.searchParams.get('matchId')!=='demo')throw httpError(404,'Not found');
      const since=seqParam(url.searchParams.get('since'));hub.accept(req,socket,head,(cursor,watermark)=>db.prepare("SELECT * FROM balls WHERE match_id='demo' AND seq>? AND seq<=? ORDER BY seq LIMIT 100").all(cursor,watermark).map(decodeBall),getState().seq,since);
    }catch(e){socket.end(`HTTP/1.1 ${e.status||400} Bad Request\r\nConnection: close\r\n\r\n`);}
  });
  const timer=intervalMs>0?setInterval(()=>{try{tick();}catch(e){console.error('Simulator:',e.message);}},Math.min(200,Math.max(25,intervalMs/5))):null;
  jobs.pump();
  return {server,db,hub,events,jobs,addBall,match,async close(){clearInterval(timer);hub.close();await new Promise(r=>server.close(r));await jobs.close();events.close();db.close();}};

}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const app=await createApp();
  const port=Number(process.env.PORT||3000);
  app.server.listen(port,'0.0.0.0',()=>console.log(`Krikbuzz Live listening at http://localhost:${port} (${aiMode()})`));
  const shutdown=async()=>{await app.close();process.exit(0);};
  process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
}
