import {randomUUID} from 'node:crypto';
import {configured,generateCommentary,generateSummary} from './ai.js';
import {decodeBall,transaction} from './db.js';
import {event} from './events.js';
import {sendPush,wicketPayload} from './push.js';
export function enqueue(db,kind,ref){
  db.prepare('INSERT OR IGNORE INTO jobs(kind,ref,available_at) VALUES (?,?,?)').run(kind,ref,Date.now());
}
export class Jobs {
  constructor(db,events,keys,{pushSender=sendPush,pollMs=100,aiConcurrency=3}={}){
    this.db=db;this.events=events;this.keys=keys;this.pushSender=pushSender;this.tasks=new Set();this.running={commentary:0,summary:0,push:0};
    this.aiConcurrency=aiConcurrency;this.timer=setInterval(()=>this.pump(),pollMs);this.timer.unref();
  }
  claim(kind){
    const now=Date.now(),claim=randomUUID();
    if(!this.db.prepare("SELECT id FROM jobs WHERE kind=? AND ((status='pending' AND available_at<=?) OR (status='running' AND lease_until<=?)) LIMIT 1").get(kind,now,now))return null;
    return transaction(this.db,()=>{
      const row=this.db.prepare(`SELECT * FROM jobs WHERE kind=? AND ((status='pending' AND available_at<=?) OR (status='running' AND lease_until<=?)) ORDER BY id LIMIT 1`).get(kind,now,now);
      if(!row)return null;
      this.db.prepare("UPDATE jobs SET status='running',attempts=attempts+1,claim=?,lease_until=? WHERE id=?").run(claim,now+120000,row.id);
      return {...row,claim,attempts:row.attempts+1};
    });
  }
  own(job){return !!this.db.prepare("SELECT id FROM jobs WHERE id=? AND claim=? AND status='running'").get(job.id,job.claim);}
  finish(job,ok){
    const max=job.kind==='push'?3:Math.max(1,Math.min(5,Number(process.env.LLM_MAX_ATTEMPTS||2)));
    this.db.prepare("UPDATE jobs SET status=?,available_at=?,lease_until=NULL,claim=NULL WHERE id=? AND claim=?").run(ok?'done':job.attempts>=max?'failed':'pending',Date.now()+Math.min(60000,5000*2**(job.attempts-1)),job.id,job.claim);
  }
  pump(){
    if(this.closed)return;
    const kinds=[['push',1],...(configured()?[['commentary',this.aiConcurrency],['summary',1]]:[])];
    for(const [kind,limit] of kinds){
      while(this.running[kind]<limit){
        let job;try{job=this.claim(kind);}catch(e){console.error('Job claim failed:',e.message);return;}if(!job)break;
        this.running[kind]++;
        const task=this.run(job).catch(e=>{console.error('Job failed:',job.kind,e.message);if(this.own(job))this.finish(job,false);})
          .finally(()=>{this.running[kind]--;this.tasks.delete(task);if(!this.closed)setImmediate(()=>this.pump());});
        this.tasks.add(task);
      }
    }
  }
  async run(job){
    const row=this.db.prepare('SELECT * FROM balls WHERE seq=?').get(job.ref);
    if(!row){this.finish(job,true);return;}
    const ball=decodeBall(row);
    if(job.kind==='commentary'){
      const result=await generateCommentary(ball);
      transaction(this.db,()=>{
        if(!this.own(job))return;
        if(result.source==='llm'){
          this.db.prepare('UPDATE balls SET commentary=?,commentary_source=? WHERE seq=?').run(result.text,'llm',ball.seq);
          event(this.db,{type:'commentary',matchId:'demo',seq:ball.seq,commentary:result.text,commentarySource:'llm'});
        }
        this.finish(job,result.source==='llm');
      });
      this.events.notify();return;
    }
    if(job.kind==='summary'){
      const result=await generateSummary(ball.score);
      transaction(this.db,()=>{
        if(!this.own(job))return;
        if(result.source==='llm'){
          this.db.prepare('UPDATE innings_summaries SET highlights=?,source=? WHERE innings=?').run(JSON.stringify(result.highlights),'llm',ball.innings);
          event(this.db,{type:'innings_summary',matchId:'demo',innings:ball.innings,seq:ball.seq,source:'llm',highlights:result.highlights});
        }
        this.finish(job,result.source==='llm');
      });
      this.events.notify();return;
    }
    if(job.kind==='push'){
      const subscriptions=this.db.prepare(`SELECT s.* FROM push_subscriptions s LEFT JOIN push_deliveries d ON d.seq=? AND d.endpoint=s.endpoint
        WHERE s.created_at<=? AND (d.status IS NULL OR d.status='retry')`).all(ball.seq,ball.timestamp);
      let retry=false;
      for(let i=0;i<subscriptions.length;i+=12){
        if(!this.own(job))return;
        // Renew the lease before each bounded batch.
        this.db.prepare('UPDATE jobs SET lease_until=? WHERE id=? AND claim=?').run(Date.now()+120000,job.id,job.claim);
        await Promise.all(subscriptions.slice(i,i+12).map(async s=>{
          let status;try{status=(await this.pushSender(s,wicketPayload(ball),this.keys)).status;}catch{status=503;}
          if(!this.own(job))return;
          const result=status>=200&&status<300?'sent':status===404||status===410?'expired':status===429||status>=500?'retry':'failed';
          if(result==='retry')retry=true;
          transaction(this.db,()=>{
            this.db.prepare('INSERT INTO push_deliveries VALUES (?,?,?) ON CONFLICT(seq,endpoint) DO UPDATE SET status=excluded.status').run(ball.seq,s.endpoint,result);
            if(result==='expired')this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint=?').run(s.endpoint);
          });
        }));
      }
      if(this.own(job))this.finish(job,!retry);
    }
  }
  status(){
    const rows=this.db.prepare('SELECT kind,status,COUNT(*) AS count FROM jobs GROUP BY kind,status').all();
    const jobs={};for(const r of rows){(jobs[r.kind]??={})[r.status]=r.count;}return jobs;
  }
  async close(){this.closed=true;clearInterval(this.timer);await Promise.allSettled([...this.tasks]);}
}
