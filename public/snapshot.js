const KEY='kb-score';
export function readSnapshot(storage){
  try{
    const data=JSON.parse(storage.getItem(KEY)||'null');
    if(!data?.match?.score||!Array.isArray(data.balls)||!Number.isSafeInteger(data.lastSeq)||data.lastSeq<0)return null;
    const s=data.match.score;if(!Array.isArray(s.batters)||!Array.isArray(s.bowling)||!Array.isArray(s.lastSix))return null;
    return data;
  }catch{return null;}
}
export function writeSnapshot(storage,match,balls,lastSeq){
  if(!match)return false;
  try{storage.setItem(KEY,JSON.stringify({match,balls:balls.slice(0,50),lastSeq,savedAt:Date.now()}));return true;}catch{return false;}
}
export function sequenceStatus(lastSeq,incoming){
  if(!Number.isSafeInteger(incoming)||incoming<=lastSeq)return 'duplicate';
  return incoming===lastSeq+1?'next':'gap';
}
