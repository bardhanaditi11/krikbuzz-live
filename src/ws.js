// Small RFC 6455 server for server-to-client JSON, masked client control frames, ping/pong and close.
import {createHash} from 'node:crypto';
const MAGIC='258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
function frame(payload,opcode=1){
  const bytes=Buffer.isBuffer(payload)?payload:Buffer.from(payload);
  let h;
  if(bytes.length<126){h=Buffer.alloc(2);h[1]=bytes.length;}
  else if(bytes.length<=65535){h=Buffer.alloc(4);h[1]=126;h.writeUInt16BE(bytes.length,2);}
  else{h=Buffer.alloc(10);h[1]=127;h.writeBigUInt64BE(BigInt(bytes.length),2);}
  h[0]=0x80|opcode;
  return Buffer.concat([h,bytes]);
}
export class Hub{
  clients=new Set();
  constructor(){this.timer=setInterval(()=>{for(const c of this.clients){if(!c.alive){c.socket.destroy();continue;}c.alive=false;c.socket.write(frame('',9));}},25000);this.timer.unref();}
  accept(req,socket,head,replayPage,watermark,since){
    const key=req.headers['sec-websocket-key'];
    if(req.headers.upgrade?.toLowerCase()!=='websocket'||req.headers['sec-websocket-version']!=='13'||!key||Buffer.from(key,'base64').length!==16){socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');return;}
    const accept=createHash('sha1').update(key+MAGIC).digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
    socket.setNoDelay(true);
    const c={socket,alive:true,buffer:Buffer.alloc(0),replaying:true,queued:[],queuedBytes:0,watermark:Math.max(watermark,since)};const cleanup=()=>this.clients.delete(c);
    socket.on('error',cleanup);socket.on('close',cleanup);
    socket.on('data',data=>this.receive(c,data));
    // Register before any asynchronous write. Live events queue during the paginated replay.
    this.clients.add(c);
    if(head.length)this.receive(c,head);
    void this.replay(c,replayPage,watermark,since);
  }
  async replay(c,replayPage,watermark,since){
    try{
      let cursor=since;
      const write=async packet=>{
        if(c.socket.destroyed)throw Error('Socket closed');
        if(!c.socket.write(packet))await new Promise((resolve,reject)=>{
          const clear=()=>{c.socket.off('drain',drain);c.socket.off('close',close);c.socket.off('error',close);};
          const drain=()=>{clear();resolve();};const close=()=>{clear();reject(Error('Socket closed'));};
          c.socket.once('drain',drain);c.socket.once('close',close);c.socket.once('error',close);
        });
      };
      while(cursor<watermark&&!c.socket.destroyed){
        const batch=replayPage(cursor,watermark);
        if(!batch.length)break;
        for(const ball of batch){await write(frame(JSON.stringify(ball)));cursor=ball.seq;}
        // Yield between database pages so simulator and other fans remain responsive.
        await new Promise(resolve=>setImmediate(resolve));
      }
      while(c.queued.length){const packet=c.queued.shift();c.queuedBytes-=packet.length;await write(packet);}
      c.replaying=false;c.socket.write(frame(JSON.stringify({type:"ready",lastSeq:c.watermark})));
    }catch{c.socket.destroy();}
  }
  receive(c,data){
    c.buffer=Buffer.concat([c.buffer,data]);
    if(c.buffer.length>65536){c.socket.destroy();return;}
    while(c.buffer.length>=2){
      const b=c.buffer;const op=b[0]&15;const masked=b[1]&128;let len=b[1]&127,offset=2;
      if(!masked||!(b[0]&128)||(b[0]&112)){c.socket.destroy();return;}
      if(len===126){if(b.length<4)return;len=b.readUInt16BE(2);offset=4;}
      if(len===127){c.socket.destroy();return;}
      if(op>=8&&len>125){c.socket.destroy();return;}
      if(b.length<offset+4+len)return;
      const mask=b.subarray(offset,offset+4),p=Buffer.from(b.subarray(offset+4,offset+4+len));
      for(let i=0;i<p.length;i++)p[i]^=mask[i%4];
      c.buffer=b.subarray(offset+4+len);
      if(op===8){c.socket.end(frame(p,8));return;}
      if(op===9)c.socket.write(frame(p,10));
      if(op===10)c.alive=true;
      // No application messages from clients: writes use authenticated HTTP.
      if(op===0||op===2||![1,8,9,10].includes(op)){c.socket.destroy();return;}
    }
  }
  send(c,payload){if(c.socket.destroyed||c.socket.writableLength>2*1024*1024){c.socket.destroy();return false;}c.socket.write(frame(JSON.stringify(payload)));return true;}
  broadcast(payload){const packet=frame(JSON.stringify(payload));for(const c of this.clients){if(payload.type==='ball'&&payload.seq<=c.watermark)continue;if(c.socket.destroyed||c.socket.writableLength+c.queuedBytes>2*1024*1024){c.socket.destroy();continue;}if(payload.type==='ball')c.watermark=payload.seq;if(c.replaying){c.queued.push(packet);c.queuedBytes+=packet.length;}else c.socket.write(packet);}}
  close(){clearInterval(this.timer);for(const c of this.clients)c.socket.destroy();this.clients.clear();}
}
