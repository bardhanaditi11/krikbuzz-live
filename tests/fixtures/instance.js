import {createApp} from '../../src/server.js';
import {once} from 'node:events';
const app=await createApp({dbPath:process.env.DB_PATH,redisUrl:process.env.REDIS_URL,intervalMs:Number(process.env.TEST_INTERVAL||0),pollMs:Number(process.env.TEST_POLL||100)});
app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
process.send({port:app.server.address().port,pid:process.pid});
process.on('message',async m=>{if(m==='close'){await app.close();process.exit(0);}});
process.on('disconnect',async()=>{await app.close();process.exit(0);});
