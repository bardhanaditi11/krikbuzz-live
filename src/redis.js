// Minimal RESP2 Pub/Sub client. Uses separate publisher/subscriber connections,
// supports redis:// and rediss://, optional ACL credentials, reconnects on loss.
import net from 'node:net';
import tls from 'node:tls';
export function command(...args){
  const chunks=[Buffer.from('*'+args.length+'\r\n')];
  for(const arg of args){const b=Buffer.from(String(arg));chunks.push(Buffer.from('$'+b.length+'\r\n'),b,Buffer.from('\r\n'));}
  return Buffer.concat(chunks);
}
export function parseResp(buffer,pos=0){
  if(pos>=buffer.length)return null;
  const end=buffer.indexOf('\r\n',pos+1);if(end<0)return null;
  const type=String.fromCharCode(buffer[pos]),val=buffer.toString('utf8',pos+1,end);
  let next=end+2;
  if(type==='+')return {value:val,next};
  if(type==='-')return {value:new Error(val),next};
  if(type===':')return {value:Number(val),next};
  if(type==='$'){
    const n=Number(val);if(n===-1)return {value:null,next};
    if(!Number.isInteger(n)||n<0||n>1024*1024)throw Error('Invalid RESP bulk length');
    if(buffer.length<next+n+2)return null;
    return {value:buffer.toString('utf8',next,next+n),next:next+n+2};
  }
  if(type==='*'){
    const n=Number(val);if(n===-1)return {value:null,next};
    if(!Number.isInteger(n)||n<0||n>1000)throw Error('Invalid RESP array length');
    const a=[];for(let i=0;i<n;i++){const r=parseResp(buffer,next);if(!r)return null;a.push(r.value);next=r.next;}
    return {value:a,next};
  }
  throw Error('Invalid RESP type');
}
export class RedisBus {
  constructor(url,channel,onEvent){
    this.url=new URL(url);if(!['redis:','rediss:'].includes(this.url.protocol))throw Error('REDIS_URL must use redis or rediss');
    this.channel=channel;this.onEvent=onEvent;this.closing=false;this.clients={};this.retries={};
    this.open('pub');this.open('sub');
  }
  open(role){
    if(this.closing)return;
    const u=this.url;
    const options={host:u.hostname,port:Number(u.port||6379)};
    const sock=u.protocol==='rediss:'?tls.connect({...options,servername:u.hostname}):net.createConnection(options);
    const client={sock,ready:false,buffer:Buffer.alloc(0),authenticated:false};
    this.clients[role]=client;
    const connected=()=>{
      if(u.password){sock.write(u.username?command('AUTH',decodeURIComponent(u.username),decodeURIComponent(u.password)):command('AUTH',decodeURIComponent(u.password)));}
      else this.authorized(role,client);
    };
    sock.on(u.protocol==='rediss:'?'secureConnect':'connect',connected);
    sock.on('error',()=>{});sock.on('close',()=>{client.ready=false;if(!this.closing)this.retries[role]=setTimeout(()=>this.open(role),500);});
    sock.on('data',chunk=>{
      try{
        client.buffer=Buffer.concat([client.buffer,chunk]);if(client.buffer.length>2*1024*1024)throw Error('RESP buffer exceeded');
        let result;while((result=parseResp(client.buffer))){client.buffer=client.buffer.subarray(result.next);const v=result.value;
          if(v instanceof Error){sock.destroy();return;}
          if(!client.authenticated){if(v==='OK')this.authorized(role,client);else sock.destroy();continue;}
          if(role==='sub'&&Array.isArray(v)){
            if(v[0]==='subscribe'&&v[1]===this.channel){client.ready=true;this.onEvent();}
            else if(v[0]==='message'&&v[1]===this.channel)this.onEvent();
          }
        }
      }catch{sock.destroy();}
    });
    sock.setNoDelay(true);
  }
  authorized(role,client){client.authenticated=true;if(role==='sub')client.sock.write(command('SUBSCRIBE',this.channel));else client.ready=true;}
  get ready(){return Boolean(this.clients.pub?.ready&&this.clients.sub?.ready);}
  publish(id){const c=this.clients.pub;if(c?.ready&&!c.sock.destroyed&&c.sock.writableLength<65536){c.sock.write(command('PUBLISH',this.channel,id));return true;}return false;}
  close(){this.closing=true;for(const t of Object.values(this.retries))clearTimeout(t);for(const c of Object.values(this.clients))c.sock.destroy();}
}
