import { RedisBus } from './redis.js';
export function event(db,payload){
  return Number(db.prepare('INSERT INTO outbox(event,created_at) VALUES (?,?)').run(JSON.stringify(payload),Date.now()).lastInsertRowid);
}
export class Events {
  constructor(db,hub,redisUrl,{pollMs=100,channel='krikbuzz:events'}={}){
    this.db=db;this.hub=hub;this.cursor=db.prepare('SELECT COALESCE(MAX(id),0) AS n FROM outbox').get().n;
    this.pollMs=pollMs;this.redis=redisUrl?new RedisBus(redisUrl,channel,()=>this.drain()):null;
    // Redis provides the fast notification; the durable outbox closes missed-publish gaps.
    this.timer=setInterval(()=>this.drain(),pollMs);this.timer.unref();
    this.redisNotifications=0;this.published=0;this.errors=0;
    if(this.redis){this.redis.onEvent=()=>{this.redisNotifications++;this.drain();};}
  }
  drain(){
    if(this.closed)return;
    try{
      const rows=this.db.prepare('SELECT id,event FROM outbox WHERE id>? ORDER BY id LIMIT 250').all(this.cursor);
      for(const row of rows){this.hub.broadcast(JSON.parse(row.event));this.cursor=row.id;}
      if(rows.length===250)setImmediate(()=>this.drain());
    }catch(e){if(!this.closed){this.errors++;console.error('Outbox drain failed:',e.message);}}
  }
  notify(){this.drain();if(this.redis?.publish(this.cursor))this.published++;}
  status(){return {configured:!!this.redis,connected:this.redis?.ready??false,published:this.published,received:this.redisNotifications,cursor:this.cursor,pollMs:this.pollMs};}
  close(){this.closed=true;clearInterval(this.timer);this.redis?.close();}
}
