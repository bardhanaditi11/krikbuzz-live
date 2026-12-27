export const TEAMS = [
  { code: 'IND', name: 'India', players: ['Rohit Sharma','Shubman Gill','Virat Kohli','Suryakumar Yadav','Hardik Pandya','Ravindra Jadeja','Axar Patel','Kuldeep Yadav','Jasprit Bumrah','Mohammed Siraj','Arshdeep Singh'] },
  { code: 'AUS', name: 'Australia', players: ['Travis Head','Mitchell Marsh','Glenn Maxwell','Tim David','Marcus Stoinis','Matthew Wade','Pat Cummins','Mitchell Starc','Adam Zampa','Josh Hazlewood','Nathan Ellis'] }
];
export const BUCKETS = ['0-5','6-10','11+'];
export const bucketFor = n => n <= 5 ? BUCKETS[0] : n <= 10 ? BUCKETS[1] : BUCKETS[2];
export const predictionScore = (guess, actual) => { const gap = Math.abs(BUCKETS.indexOf(guess)-BUCKETS.indexOf(actual)); return gap === 0 ? 10 : gap === 1 ? 3 : 0; };
export const overs = balls => Math.floor(balls/6)+'.'+(balls%6);
export const rate = (runs,balls) => balls ? Number((runs*6/balls).toFixed(2)) : 0;
export function startInnings(innings=1, firstScore=null) {
  const side=(innings-1)%2;
  return { innings, cycle: Math.ceil(innings/2), team: TEAMS[side].code, opponent:TEAMS[1-side].code, target:side===1 && firstScore!==null ? firstScore+1:null, runs:0,wickets:0,legalBalls:0,overs:'0.0',runRate:0,extras:0,overRuns:0,deliveriesInOver:0,finished:false, freeHit:false, striker:0,nonStriker:1,nextBatter:2,batters:TEAMS[side].players.map(name=>({name,runs:0,balls:0,fours:0,sixes:0,out:false})),bowling:[],lastSix:[] };
}
export function upcoming(s) {
  if(s.finished) return {innings:s.innings+1,over:1};
  return {innings:s.innings,over:Math.floor(s.legalBalls/6)+1+(s.deliveriesInOver>0?1:0)};
}
export function predictionTarget(s) {
  const p=upcoming(s); return p.over>20?{innings:s.innings+1,over:1}:p;
}
export function randomOutcome(random=Math.random) {
  const r=random();
  if(r<.035)return 'WD'; if(r<.05)return 'NB'; if(r<.1)return 'W';
  if(r<.32)return '0'; if(r<.65)return '1'; if(r<.78)return '2'; if(r<.80)return '3'; if(r<.94)return '4'; return '6';
}
export function applyBall(previous, outcome, seq, now=Date.now()) {
  let s=structuredClone(previous);
  if(s.finished) s=startInnings(s.innings+1,s.innings%2===1?s.runs:null);
  if(!['WD','NB','W','0','1','2','3','4','6'].includes(outcome)) throw new Error('Invalid outcome');
  if(s.freeHit&&outcome==='W')outcome='0'; // No simulated dismissals on a free hit.
  const over=Math.floor(s.legalBalls/6)+1, ballInOver=s.legalBalls%6+1;
  const batter=s.batters[s.striker], batterName=batter.name;
  const fielding=TEAMS[(s.innings)%2];
  const bowler=fielding.players[6+((over-1)%5)];
  let bowling=s.bowling.find(b=>b.name===bowler);
  if(!bowling){bowling={name:bowler,runs:0,balls:0,wickets:0};s.bowling.push(bowling);}
  const legal=!['WD','NB'].includes(outcome), wicket=outcome==='W';
  if(outcome==='NB')s.freeHit=true;else if(legal)s.freeHit=false;
  const batRuns=legal&&!wicket?Number(outcome):0, extras=legal?0:1, runs=batRuns+extras;
  s.runs+=runs;s.extras+=extras;s.overRuns+=runs;s.deliveriesInOver++;bowling.runs+=runs;
  if(legal){s.legalBalls++;batter.balls++;bowling.balls++;}
  if(wicket){s.wickets++;batter.out=true;bowling.wickets++;if(s.nextBatter<11)s.striker=s.nextBatter++;}
  if(batRuns){batter.runs+=batRuns;if(batRuns===4)batter.fours++;if(batRuns===6)batter.sixes++;}
  const swap=()=>{[s.striker,s.nonStriker]=[s.nonStriker,s.striker];};
  if(batRuns%2===1)swap();
  const complete=legal&&s.legalBalls%6===0;
  if(complete)swap();
  s.overs=overs(s.legalBalls);s.runRate=rate(s.runs,s.legalBalls);
  s.finished=s.wickets===10||s.legalBalls===120||(s.target!==null&&s.runs>=s.target);
  s.lastSix=[...s.lastSix,{seq,outcome,over,ballInOver}].slice(-6);
  const settledOver=complete||s.finished?{innings:s.innings,over,runs:s.overRuns,bucket:bucketFor(s.overRuns)}:null;
  if(complete){s.overRuns=0;s.deliveriesInOver=0;}
  const ball={type:'ball',matchId:'demo',seq,innings:s.innings,over,ballInOver,displayOver:`${over-1}.${ballInOver}`,outcome,legal,wicket,runs,batRuns,extras,batter:batterName,bowler,timestamp:now,score:s,settledOver,predictionTarget:predictionTarget(s)};
  return ball;
}
export function commentaryFor(b,variant=0) {
  const {batter,bowler,outcome,runs}=b;
  const options=outcome==='W'?[ `Wicket! ${bowler} dismisses ${batter}.`,`${batter} is out — a wicket for ${bowler}.` ]:
  outcome==='WD'?[ `Wide from ${bowler}; one extra added.`,`${bowler} concedes a wide, adding an extra.` ]:
  outcome==='NB'?[ `No-ball from ${bowler}; one extra added.`,`An extra for the no-ball from ${bowler}.` ]:
  outcome==='0'?[ `${bowler} to ${batter}, no run.`,`Dot ball for ${bowler} against ${batter}.` ]:
  outcome==='4'?[ `Four! ${batter} adds a boundary.`,`${batter} finds the boundary for four.` ]:
  outcome==='6'?[ `Six! ${batter} adds six runs.`,`${batter} scores a maximum.` ]:
  [`${batter} takes ${runs} run${runs===1?'':'s'} off ${bowler}.`,`${runs} run${runs===1?'':'s'} to ${batter}.`];
  return options[variant===1?1:0];
}
export function factsAnswer(question,state) {
  const q=question.toLowerCase();
  if(/top scorer|highest scorer|most runs|leading scor|top batter/.test(q)){
    const top=[...state.batters].filter(b=>b.balls||b.runs).sort((a,b)=>b.runs-a.runs||a.balls-b.balls)[0];
    return top?`In this innings, ${top.name} is the top scorer with ${top.runs} runs off ${top.balls} legal balls.`:'No batter has faced a legal delivery in this innings yet.';
  }
  if(/best bowl|most wicket|leading wicket/.test(q)){
    const top=[...state.bowling].sort((a,b)=>b.wickets-a.wickets||a.runs-b.runs)[0];
    return top?`${top.name} has ${top.wickets} wicket${top.wickets===1?'':'s'} for ${top.runs} runs in this innings.`:'No bowling figures are available yet.';
  }
  if(/run rate|rr\b/.test(q))return `${state.team}'s current run rate is ${state.runRate.toFixed(2)} runs per over.`;
  if(/required|need|target|chase/.test(q))return state.target===null?'The chase target is not available until the first innings ends.':`${state.team} need ${Math.max(0,state.target-state.runs)} more runs from at most ${Math.max(0,120-state.legalBalls)} legal balls to reach ${state.target}.`;
  if(/extras/.test(q))return `${state.team} have ${state.extras} extras in this innings.`;
  if(/score|wickets|overs|how many runs|how many balls/.test(q))return `${state.team} are ${state.runs}/${state.wickets} after ${state.overs} overs (${state.legalBalls} legal balls).`;
  if(/last ball|last delivery/.test(q))return state.lastSix.length?`The last delivery was ${state.lastSix.at(-1).outcome==='W'?'a wicket':state.lastSix.at(-1).outcome==='WD'?'a wide':state.lastSix.at(-1).outcome==='NB'?'a no-ball':state.lastSix.at(-1).outcome+' runs'}.`:'No delivery has been recorded yet.';
  return null;
}
