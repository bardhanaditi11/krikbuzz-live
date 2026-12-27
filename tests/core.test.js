import test from 'node:test';
import assert from 'node:assert/strict';
import {startInnings,applyBall,predictionScore,bucketFor,commentaryFor,factsAnswer,predictionTarget} from '../src/cricket.js';
test('legal deliveries, extras, wickets, run rate and strike are ball-accurate',()=>{
  let s=startInnings();let b=applyBall(s,'WD',1);assert.equal(b.score.runs,1);assert.equal(b.score.legalBalls,0);assert.equal(b.score.overs,'0.0');assert.equal(b.score.extras,1);assert.equal(b.legal,false);
  b=applyBall(b.score,'NB',2);assert.equal(b.score.legalBalls,0);assert.equal(b.score.runs,2);
  b=applyBall(b.score,'4',3);assert.equal(b.score.runRate,36);assert.equal(b.score.batters[0].runs,4);
  b=applyBall(b.score,'W',4);assert.equal(b.score.wickets,1);assert.equal(b.score.overs,'0.2');assert.equal(b.score.batters[0].out,true);
  for(let i=0;i<4;i++)b=applyBall(b.score,'1',5+i);
  assert.equal(b.score.overs,'1.0');assert.equal(b.settledOver.runs,10);assert.equal(b.settledOver.bucket,'6-10');assert.equal(b.score.deliveriesInOver,0);
  assert.deepEqual(predictionTarget(b.score),{innings:1,over:2});assert.equal(b.score.runs,10);
});
test('innings finish at 120 legal balls, 10 wickets or chase target; sequence remains independent',()=>{
  let s=startInnings();let b;
  for(let i=1;i<=120;i++){b=applyBall(s,'1',i);s=b.score;}
  assert.equal(s.finished,true);assert.equal(s.overs,'20.0');
  b=applyBall(s,'6',121);assert.equal(b.innings,2);assert.equal(b.score.target,121);assert.equal(b.seq,121);
  s=startInnings();for(let i=1;i<=10;i++)s=applyBall(s,'W',i).score;assert.equal(s.finished,true);
  s=startInnings(2,2);b=applyBall(s,'4',1);assert.equal(b.score.finished,true);assert.equal(applyBall(b.score,'0',2).score.cycle,2);
});
test('bucket boundaries, adjacent points, factual commentary and answers',()=>{
  assert.deepEqual([0,5,6,10,11,20].map(bucketFor),['0-5','0-5','6-10','6-10','11+','11+']);
  assert.equal(predictionScore('0-5','0-5'),10);assert.equal(predictionScore('0-5','6-10'),3);assert.equal(predictionScore('0-5','11+'),0);
  const b=applyBall(startInnings(),'6',1);assert.match(commentaryFor(b),/Rohit Sharma/);assert.match(factsAnswer('top scorer',b.score),/6 runs/);assert.equal(factsAnswer('weather today',b.score),null);
});
