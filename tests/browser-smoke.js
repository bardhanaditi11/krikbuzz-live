// Optional real Chromium QA: npm install --no-save playwright
// npx playwright install chromium && npm run test:browser
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createApp} from '../src/server.js';
let chromium;try{({chromium}=await import('playwright'));}catch{throw Error('Install optional Playwright: npm install --no-save playwright; npx playwright install chromium');}
const app=await createApp({dbPath:':memory:',intervalMs:0,redisUrl:'',seed:false});
app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
const url='http://127.0.0.1:'+app.server.address().port;
let browser;
try{
  browser=await chromium.launch({headless:true});
  const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const page=await mobile.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  // A synthetic browser speech result verifies the voice-to-question UI wiring,
  // not the OS microphone or cloud speech-recognition service.
  await page.addInitScript(()=>{window.SpeechRecognition=class{start(){this.onstart?.();this.onresult?.({results:[[{transcript:'Who is the top scorer?'}]]});this.onend?.();}};});
  await page.goto(url);await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('Live'));
  assert.equal(await page.locator('#score-number').innerText(),'0/0');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Mobile horizontal overflow');
  const second=await browser.newPage({viewport:{width:1366,height:900}});await second.goto(url);
  await second.waitForFunction(()=>document.querySelector('#connection').textContent.includes('Live'));
  await page.locator('#auth-btn').click();await page.locator('#auth-switch').click();
  await page.locator('#name-input').fill('Browser Fan');await page.locator('#email-input').fill('browser-test@example.test');await page.locator('#password-input').fill('browser-test-password');
  await page.locator('#submit-auth').click();await page.getByRole('button',{name:'Sign out'}).waitFor();
  await page.locator('[data-bucket="0-5"]').click();await page.locator('#predict-btn').click();await page.getByText('Prediction locked',{exact:true}).first().waitFor();
  app.addBall('4');for(let i=0;i<5;i++)app.addBall('0');
  await page.waitForFunction(()=>document.querySelector('#score-number').textContent==='4/0');
  await second.waitForFunction(()=>document.querySelector('#score-number').textContent==='4/0');
  await page.locator('[data-tab="leaderboard"]').click();await page.locator('#leaderboard-content').getByText('10 pts',{exact:true}).waitFor();
  await page.locator('[data-tab="chat"]').click();await page.locator('#chat-message').fill('Amazing cricket!');
  await page.locator('#chat-form button').click();await page.locator('#messages').getByText('Amazing cricket!',{exact:true}).waitFor();
  await second.locator('[data-tab="chat"]').click();await second.locator('#messages').getByText('Amazing cricket!',{exact:true}).waitFor();
  await page.locator('#voice-btn').click();await page.waitForFunction(()=>/top scorer with 4 runs/.test(document.querySelector('#answer').textContent));
  await page.locator('[data-tab="scorecard"]').click();await page.locator('#scorecard-content').getByText('Rohit Sharma',{exact:false}).waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready);
  // Cache must be installed and have taken control before offline navigation.
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await mobile.setOffline(true);await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('[data-tab="scorecard"]').click();await page.locator('#scorecard-content').getByText('Rohit Sharma',{exact:false}).waitFor();
  assert.equal(await page.locator('#score-number').innerText(),'4/0');
  await mobile.setOffline(false);app.addBall('1');
  await page.waitForFunction(()=>document.querySelector('#score-number').textContent==='5/0');
  assert.deepEqual(errors,[]);
  console.log('Chromium mobile + desktop: score, auth, prediction, chat, voice input wiring, offline reload and replay passed.');
}finally{await browser?.close();await app.close();}
