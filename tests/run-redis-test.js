import {spawnSync} from 'node:child_process';
const result=spawnSync(process.execPath,['--test','--test-name-pattern','real Redis integration','tests/multinode.test.js'],{stdio:'inherit',env:{...process.env,REDIS_TEST_URL:process.env.REDIS_TEST_URL||'redis://127.0.0.1:6379'}});
process.exitCode=result.status??1;
