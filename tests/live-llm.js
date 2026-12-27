import assert from 'node:assert/strict';
import {configured,generateCommentary,generateSummary,answerQuestion,moderate} from '../src/ai.js';
import {applyBall,startInnings} from '../src/cricket.js';
if(!configured())throw Error('Set LLM_BASE_URL, LLM_API_KEY and LLM_MODEL in .env first.');
const ball=applyBall(startInnings(),'4',1);
const commentary=await generateCommentary(ball);assert.equal(commentary.source,'llm','Provider did not return a valid grounded sentence');
console.log('Commentary:',commentary.text);
const summary=await generateSummary(ball.score);assert.equal(summary.source,'llm','Provider did not return valid three-highlight summary');
console.log('Highlights:',summary.highlights);
const answer=await answerQuestion('Who is the top scorer?',ball.score);assert.match(answer,/4 runs/);
console.log('Ask:',answer);
const moderation=await moderate('Wonderful cricket!');assert.equal(moderation.source,'llm','Moderation provider unavailable');
console.log('Moderation: provider returned',moderation.allowed?'ALLOW':'BLOCK');

const block=await moderate('You are a pathetic excuse for a human being.');assert.equal(block.source,'llm');assert.equal(block.allowed,false,'Provider failed to block personal abuse');console.log('Model moderation blocked a direct insult.');
