import {readSnapshot,writeSnapshot,sequenceStatus} from './snapshot.js';
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let visibleFeed=8;
let pushRegistration=null,currentSubscription=null,installPrompt=null,renderQueued=false,starting=false;
let token=localStorage.getItem('kb-token'),user=null,match=null,lastSeq=0,balls=[],predictions=[],leaders=[],messages=[],selected=null,targetKey='',socket=null,reconnectTimer=null,retry=1000,activeTab='live',authMode='login',authAction=null,toastTimer;
const teams={IND:{name:'India',flag:'🇮🇳'},AUS:{name:'Australia',flag:'🇦🇺'}};
function toast(message){$('toast').textContent=message;$('toast').classList.remove('hidden');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.add('hidden'),3500);}
async function api(path,options={}){
  const response=await fetch('/api'+path,{signal:AbortSignal.timeout(12000),...options,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...options.headers}});
  const data=await response.json();if(!response.ok)throw Object.assign(new Error(data.error||'Request failed'),{status:response.status});return data;
}
const post=(path,data)=>api(path,{method:'POST',body:JSON.stringify(data)});
const cls=o=>o==='W'?'wicket':o==='4'||o==='6'?'boundary':o==='WD'||o==='NB'?'extra':'';
const ballPill=b=>'<span class="ball-pill '+cls(b.outcome)+'" aria-label="'+esc(b.outcome==='W'?'Wicket':b.outcome==='WD'?'Wide':b.outcome==='NB'?'No-ball':b.outcome+' runs')+'">'+esc(b.outcome)+'</span>';
function setConnection(text,online){$('connection').innerHTML='<i></i> '+esc(text);$('connection').classList.toggle('offline',!online);if(match&&!online)$('last-update').textContent='Saved score · Ball #'+lastSeq;}
function showTab(tab){activeTab=tab;document.querySelectorAll('[data-tab]').forEach(b=>{const on=b.dataset.tab===tab;b.classList.toggle('active',on);b.setAttribute('aria-selected',String(on));b.tabIndex=on?0:-1;});document.querySelectorAll('.panel').forEach(p=>p.classList.toggle('hidden',p.id!=='panel-'+tab));document.querySelectorAll('.top-nav [data-nav]').forEach(b=>b.classList.toggle('active',b.dataset.nav===tab));if(tab==='chat')scrollChat();}
document.querySelectorAll('[data-tab],[data-nav]').forEach(b=>b.addEventListener('click',()=>showTab(b.dataset.tab||b.dataset.nav)));
document.querySelector('.tabs').addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const tabs=[...document.querySelectorAll('[data-tab]')],at=tabs.findIndex(t=>t.dataset.tab===activeTab),next=e.key==='Home'?0:e.key==='End'?tabs.length-1:(at+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;showTab(tabs[next].dataset.tab);tabs[next].focus();});
function saveSnapshot(){writeSnapshot(localStorage,match,balls,lastSeq);}
function renderScore(){
  if(!match)return;const s=match.score,bat=teams[s.team],opp=teams[s.opponent],hero=$('score-hero');
  hero.querySelector('.score-team .flag').textContent=bat.flag;hero.querySelector('.opponent .flag').textContent=opp.flag;
  $('batting-team').textContent=bat.name;$('batting-code').textContent=s.team;$('opponent-name').textContent=opp.name;$('opponent-code').textContent=s.opponent;
  $('score-number').textContent=s.runs+'/'+s.wickets;$('score-overs').textContent=s.overs+' overs';$('run-rate').textContent=s.runRate.toFixed(2);
  $('match-innings').textContent='Match '+s.cycle+' · '+(s.innings%2===1?'1st innings':'2nd innings')+(s.finished?' · Complete':'');
  $('chase-info').textContent=s.target===null?'20-over match':Math.max(0,s.target-s.runs)+' needed to win';
  $('recent-balls').innerHTML=s.lastSix.length?s.lastSix.map(ballPill).join(''):'<span class="muted-light">Awaiting first delivery</span>';
  $('last-update').textContent=lastSeq?'Ball #'+lastSeq+' · '+(navigator.onLine?'Live sequence':'Saved offline'):'Awaiting first ball';
  $('ai-mode').textContent=match.aiMode||'Grounded match insights';
  renderPrediction();renderScorecard();renderSummary();
}
function renderSummary(){
  const summary=match?.latestSummary;
  $('innings-summary').classList.toggle('hidden',!summary);
  if(!summary)return;
  $('summary-source').textContent=(summary.source==='llm'?'AI verified':'Grounded facts')+' · Innings '+summary.innings;
  $('summary-highlights').innerHTML=summary.highlights.map(x=>'<li>'+esc(x)+'</li>').join('');
}
function queueRender(){if(renderQueued)return;renderQueued=true;requestAnimationFrame(()=>{renderQueued=false;renderScore();renderFeed();saveSnapshot();});}
function renderFeed(){
  $('feed').innerHTML=balls.length?balls.slice(0,visibleFeed).map(b=>'<article class="feed-item"><div class="feed-over">'+esc(b.displayOver)+'</div>'+ballPill(b)+'<div><h3>'+esc(b.bowler)+' to '+esc(b.batter)+'</h3><p>'+esc(b.commentary||'Delivery recorded.')+'</p><div class="feed-meta">'+esc(b.score.team)+' '+b.score.runs+'/'+b.score.wickets+' · '+(b.commentarySource==='llm'?'AI commentary':'Match commentary')+'</div></div></article>').join(''):'<div class="empty">Waiting for the next delivery.</div>';
  $('more-feed').classList.toggle('hidden',balls.length<=visibleFeed);
}
$('more-feed').addEventListener('click',()=>{visibleFeed+=8;renderFeed();});
function renderScorecard(){
  if(!match)return;const s=match.score;
  $('scorecard-caption').textContent=teams[s.team].name+' · '+s.overs+' overs · '+s.runs+'/'+s.wickets;
  const bat=s.batters.filter((b,i)=>b.balls||b.runs||b.out||i===s.striker||i===s.nonStriker).map(b=>'<tr><td class="'+(!s.finished&&s.batters[s.striker]===b?'batter-active':'')+'">'+esc(b.name)+(!s.finished&&s.batters[s.striker]===b?' *':'')+'<div class="rank-meta">'+(b.out?'Out':s.finished?'Not out':'Batting')+'</div></td><td>'+b.runs+'</td><td>'+b.balls+'</td><td>'+b.fours+'</td><td>'+b.sixes+'</td><td>'+(b.balls?(b.runs*100/b.balls).toFixed(1):'—')+'</td></tr>').join('');
  const bowl=s.bowling.map(b=>'<tr><td>'+esc(b.name)+'</td><td>'+Math.floor(b.balls/6)+'.'+b.balls%6+'</td><td>'+b.runs+'</td><td>'+b.wickets+'</td><td>'+(b.balls?(b.runs*6/b.balls).toFixed(2):'—')+'</td></tr>').join('');
  $('scorecard-content').innerHTML='<table class="score-table"><thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead><tbody>'+bat+'<tr><td>Extras</td><td colspan="5">'+s.extras+'</td></tr><tr><td><b>Total</b></td><td colspan="5"><b>'+s.runs+'/'+s.wickets+'</b></td></tr></tbody></table><h3 class="table-sub">Bowling</h3><table class="score-table"><thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr></thead><tbody>'+bowl+'</tbody></table>';
}
function renderPrediction(){
  if(!match)return;const p=match.predictionTarget,key=p.innings+':'+p.over;
  if(key!==targetKey){targetKey=key;selected=null;$('prediction-feedback').textContent='';}
  const existing=predictions.find(x=>x.innings===p.innings&&x.over===p.over);
  $('prediction-over').textContent='Over '+p.over+' · Innings '+(p.innings%2===1?'1':'2');
  $('prediction-status').textContent=existing?'LOCKED':'OPEN';$('prediction-status').classList.toggle('locked',!!existing);
  document.querySelectorAll('[data-bucket]').forEach(b=>{const on=(existing?.bucket||selected)===b.dataset.bucket;b.classList.toggle('selected',on);b.setAttribute('aria-pressed',String(on));b.disabled=!!existing;});
  const recent=predictions.find(x=>x.status==='scored');$('last-prediction').classList.toggle('hidden',!recent);if(recent)$('last-prediction').textContent='Last result: Over '+recent.over+' · '+recent.bucket+' predicted, '+recent.actual+' actual · +'+recent.points+' pts';
  $('predict-btn').disabled=!!existing||!selected||!navigator.onLine;$('predict-btn').textContent=existing?'Prediction locked':user?'Lock prediction':'Sign in to predict';
}
document.querySelectorAll('[data-bucket]').forEach(b=>b.addEventListener('click',()=>{selected=b.dataset.bucket;renderPrediction();}));
$('predict-btn').addEventListener('click',()=>{if(!user){openAuth(()=>submitPrediction());return;}submitPrediction();});
async function submitPrediction(){if(!selected||!match)return;const p={...match.predictionTarget,bucket:selected};$('predict-btn').disabled=true;try{const data=await post('/matches/demo/predictions',p);predictions.unshift(data.prediction);$('prediction-feedback').textContent='Prediction saved. Points are awarded after the over.';toast('Prediction locked!');}catch(e){$('prediction-feedback').textContent=e.message;}finally{renderPrediction();}}
function renderLeaderboard(){const rows=xs=>xs.length?xs.map(r=>'<div class="leader-row"><span class="rank-num '+(r.rank===1?'first':'')+'">'+r.rank+'</span><div><div class="rank-name">'+esc(r.name)+(r.userId===user?.id?' (You)':'')+'</div><div class="rank-meta">'+r.correct+' correct · '+r.predictions+' scored</div></div><span class="rank-points">'+r.points+' pts</span></div>').join(''):'<div class="empty">No predictions yet. Pick the next over to join the leaderboard.</div>';
$('leaderboard-content').innerHTML=rows(leaders);$('mini-leaderboard').innerHTML=rows(leaders.slice(0,3));}
function renderMessages(){const nearBottom=$('messages').scrollHeight-$('messages').scrollTop-$('messages').clientHeight<80;$('messages').innerHTML=messages.length?messages.map(m=>'<div class="message"><span class="avatar" aria-hidden="true">'+esc(m.name.slice(0,1).toUpperCase())+'</span><div><strong>'+esc(m.name)+'</strong><time>'+esc(new Date(m.timestamp).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}))+'</time><p>'+esc(m.text)+'</p></div></div>').join(''):'<div class="empty">No messages yet. Start the conversation!</div>';if(nearBottom)scrollChat();}
function scrollChat(){$('messages').scrollTop=$('messages').scrollHeight;}
function addMessage(m){if(!messages.some(x=>x.id===m.id)){messages.push(m);messages.sort((a,b)=>a.id-b.id);messages=messages.slice(-100);renderMessages();}}
$('chat-form').addEventListener('submit',async e=>{e.preventDefault();if(!user){openAuth();return;}const input=$('chat-message'),button=e.submitter;button.disabled=true;$('chat-status').textContent='Checking message…';try{const data=await post('/matches/demo/chat',{text:input.value});input.value='';$('chat-status').textContent='';addMessage(data.message);scrollChat();}catch(err){$('chat-status').textContent=err.message;}finally{button.disabled=false;}});
document.querySelectorAll('[data-question]').forEach(b=>b.addEventListener('click',()=>{$('question-input').value=b.dataset.question;$('ask-form').requestSubmit();}));
$('ask-form').addEventListener('submit',async e=>{e.preventDefault();const q=$('question-input').value.trim();if(!q)return;$('ask-btn').disabled=true;$('answer').classList.remove('hidden');$('answer').textContent='Looking up the current innings…';try{const r=await post('/matches/demo/ask',{question:q});$('answer').textContent=r.answer+' (as of ball #'+r.asOfSeq+')';}catch(err){$('answer').textContent=err.message;}finally{$('ask-btn').disabled=false;}});
const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
if(Speech){$('voice-btn').classList.remove('hidden');$('voice-btn').addEventListener('click',()=>{
  const recognition=new Speech();recognition.lang='en-IN';recognition.interimResults=false;$('voice-btn').disabled=true;
  recognition.onstart=()=>$('voice-status').textContent='Listening…';
  recognition.onresult=e=>{$('question-input').value=e.results[0][0].transcript.slice(0,400);$('voice-status').textContent='';$('ask-form').requestSubmit();};
  recognition.onerror=()=>$('voice-status').textContent='Voice unavailable; type instead.';
  recognition.onend=()=>{$('voice-btn').disabled=false;if($('voice-status').textContent==='Listening…')$('voice-status').textContent='';};
  try{recognition.start();}catch{$('voice-btn').disabled=false;$('voice-status').textContent='Microphone unavailable.';}
});}else $('voice-status').textContent='Voice not supported on this browser.';
function openAuth(action=null){authAction=action;authMode='login';renderAuth();$('auth-dialog').showModal();}
function renderAuth(){const signup=authMode==='signup';$('auth-title').textContent=signup?'Join Krikbuzz Live':'Welcome back';$('auth-subtitle').textContent=signup?'Create a fan account to join the action.':'Sign in to predict and chat.';$('name-label').classList.toggle('hidden',!signup);$('name-input').required=signup;$('password-input').autocomplete=signup?'new-password':'current-password';$('submit-auth').textContent=signup?'Create account':'Sign in';$('auth-switch-label').textContent=signup?'Already a fan?':'New here?';$('auth-switch').textContent=signup?'Sign in':'Create an account';$('auth-error').textContent='';}
$('auth-btn').addEventListener('click',async()=>{if(user){try{await post('/auth/logout',{});}catch{}token=null;user=null;localStorage.removeItem('kb-token');predictions=[];renderUser();toast('Signed out');}else openAuth();});
$('auth-switch').addEventListener('click',()=>{authMode=authMode==='login'?'signup':'login';renderAuth();});
$('close-dialog').addEventListener('click',()=>$('auth-dialog').close());
$('auth-form').addEventListener('submit',async e=>{e.preventDefault();$('submit-auth').disabled=true;$('auth-error').textContent='';try{const data=await post('/auth/'+authMode,{email:$('email-input').value,password:$('password-input').value,name:$('name-input').value});token=data.token;user=data.user;localStorage.setItem('kb-token',token);$('password-input').value='';$('auth-dialog').close();renderUser();await refreshPredictions();toast('Welcome, '+user.name+'!');const action=authAction;authAction=null;if(action)action();}catch(err){$('auth-error').textContent=err.message;}finally{$('submit-auth').disabled=false;}});
function renderUser(){$('admin-card').classList.toggle('hidden',user?.role!=='admin');$('auth-btn').textContent=user?'Sign out':'Sign in';$('auth-btn').title=user?'Signed in as '+user.name:'';renderPrediction();renderLeaderboard();}
async function refreshPredictions(){if(!user)return;try{const data=await api('/matches/demo/predictions');predictions=data.predictions;renderPrediction();}catch{}}
async function refreshSocial(){const [l,c]=await Promise.allSettled([api('/matches/demo/leaderboard'),api('/matches/demo/chat')]);if(l.status==='fulfilled'){leaders=l.value.leaderboard;renderLeaderboard();}if(c.status==='fulfilled'){for(const m of c.value.messages)addMessage(m);renderMessages();}else if(!messages.length)$('messages').innerHTML='<div class="empty">Chat unavailable. Reconnecting…</div>';}
function acceptBall(b){const status=sequenceStatus(lastSeq,b.seq);if(status==='duplicate')return;if(status==='gap'){socket?.close();return;}lastSeq=b.seq;match={...match,score:b.score,lastSeq,predictionTarget:b.predictionTarget};balls.unshift(b);balls=balls.slice(0,80);queueRender();if(b.settledOver)refreshPredictions();}
function connect(){
  if(!navigator.onLine){setConnection('Offline',false);return;}
  if(socket?.readyState===WebSocket.OPEN||socket?.readyState===WebSocket.CONNECTING)return;
  clearTimeout(reconnectTimer);setConnection('Connecting',false);
  const scheme=location.protocol==='https:'?'wss:':'ws:';socket=new WebSocket(scheme+'//'+location.host+'/ws?matchId=demo&since='+lastSeq);
  socket.onopen=()=>{retry=1000;setConnection('Catching up',false);};
  socket.onmessage=e=>{try{const d=JSON.parse(e.data);if(d.type==='ready'){setConnection('Live',true);refreshSocial();refreshPredictions();queueRender();}else if(d.type==='ball')acceptBall(d);else if(d.type==='commentary'){const b=balls.find(b=>b.seq===d.seq);if(b){b.commentary=d.commentary;b.commentarySource=d.commentarySource;queueRender();}}else if(d.type==='chat')addMessage(d.message);else if(d.type==='leaderboard'){leaders=d.leaderboard;renderLeaderboard();}else if(d.type==='innings_summary'){if(!match.latestSummary||d.innings>=match.latestSummary.innings){match.latestSummary=d;renderSummary();saveSnapshot();if(d.source==='template')toast(d.highlights[0]);}}}catch{}};
  socket.onclose=()=>{saveSnapshot();setConnection(navigator.onLine?'Reconnecting':'Offline',false);reconnectTimer=setTimeout(connect,retry);retry=Math.min(retry*2,15000);};socket.onerror=()=>socket.close();
}
async function init(){
  if(starting)return;starting=true;
  try{const cached=readSnapshot(localStorage);if(cached&&!match){match=cached.match;balls=cached.balls;lastSeq=cached.lastSeq;renderScore();renderFeed();setConnection('Saved score',false);}}catch{}
  try{
    if(token)try{user=(await api('/auth/me')).user;}catch(e){if(e.status===401){token=null;localStorage.removeItem('kb-token');}}
    renderUser();
    const data=await api('/matches'),m=data.matches.find(m=>m.id==='demo');
    if(match&&lastSeq<=m.lastSeq){
      // Reuse saved cursor; WS will replay every missed delivery, not just newest 60.
      match={...match,aiMode:m.aiMode,latestSummary:m.latestSummary};
    }else{
      const history=await api('/matches/demo/balls?since='+Math.max(0,m.lastSeq-60));
      match=m;balls=history.balls.slice(-80).reverse();lastSeq=history.lastSeq;
      if(balls[0])match={...m,score:balls[0].score,lastSeq,predictionTarget:balls[0].predictionTarget};
    }
    renderScore();renderFeed();saveSnapshot();connect();
  }catch(e){if(!match){$('feed').innerHTML='<div class="empty">Could not connect to the match. Retrying…</div>';setTimeout(init,3000);}else{setConnection('Saved score',false);connect();}}
  finally{starting=false;}
}
window.addEventListener('online',()=>{if(!match)init();else connect();});
window.addEventListener('offline',()=>{setConnection('Offline',false);socket?.close();renderPrediction();});
function base64Key(s){const base=s.replace(/-/g,'+').replace(/_/g,'/');return Uint8Array.from(atob(base+'='.repeat((4-base.length%4)%4)),x=>x.charCodeAt(0));}
async function syncPushButton(){
  if(!pushRegistration)return;
  const sub=await pushRegistration.pushManager.getSubscription();currentSubscription=sub;
  $('push-btn').textContent=sub?'Disable wicket alerts':'Enable wicket alerts';
  $('push-btn').setAttribute('aria-pressed',String(!!sub));
  $('push-btn').disabled=false;
}
async function setupPush(){
  if(!('serviceWorker' in navigator)||!('PushManager' in window)||!('Notification' in window)){
    $('push-btn').disabled=true;$('push-status').textContent='Web Push requires a secure, supported browser.';return;
  }
  try{await navigator.serviceWorker.register('/sw.js');pushRegistration=await navigator.serviceWorker.ready;await syncPushButton();}
  catch{$('push-btn').disabled=true;$('push-status').textContent='Notification registration failed.';}
}
$('push-btn').disabled=true;
$('push-btn').addEventListener('click',async()=>{
  if(!pushRegistration)return;$('push-btn').disabled=true;$('push-status').textContent='';
  try{
    let sub=currentSubscription;
    if(sub){const data=sub.toJSON();await post('/push/unsubscribe',{endpoint:data.endpoint,auth:data.keys.auth});await sub.unsubscribe();$('push-status').textContent='Wicket alerts disabled.';}
    else{
      const permission=await Notification.requestPermission();if(permission!=='granted')throw Error('Notification permission was not granted.');
      const {publicKey}=await api('/push/key');
      sub=await pushRegistration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:base64Key(publicKey)});
      try{await post('/push/subscribe',sub.toJSON());}catch(e){await sub.unsubscribe();throw e;}
      $('push-status').textContent='Wicket alerts are enabled, even when this page is closed.';
    }
  }catch(e){$('push-status').textContent=e.message;}finally{await syncPushButton();}
});
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;$('install-btn').classList.remove('hidden');});
$('install-btn').addEventListener('click',async()=>{if(installPrompt){await installPrompt.prompt();await installPrompt.userChoice;installPrompt=null;$('install-btn').classList.add('hidden');}});
window.addEventListener('appinstalled',()=>{$('install-btn').classList.add('hidden');installPrompt=null;});
document.querySelectorAll('[data-simulate]').forEach(b=>b.addEventListener('click',async()=>{
  b.disabled=true;try{await post('/matches/demo/simulate',b.dataset.simulate==='random'?{}:{outcome:b.dataset.simulate});$('admin-status').textContent='Delivery simulated.';}
  catch(e){$('admin-status').textContent=e.message;}finally{b.disabled=false;}
}));
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
showTab('live');init();setupPush();
