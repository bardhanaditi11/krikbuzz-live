import {randomBytes,randomUUID,scrypt,timingSafeEqual,createHash} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(scrypt);
export async function hashPassword(value){const salt=randomBytes(16).toString('hex');const hash=await derive(value,salt,64);return salt+':'+hash.toString('hex');}
export async function checkPassword(value,stored){const [salt,hex]=stored.split(':');const actual=await derive(value,salt,64);const expected=Buffer.from(hex,'hex');return expected.length===actual.length&&timingSafeEqual(expected,actual);}
const digest=token=>createHash('sha256').update(token).digest('hex');
export const publicUser=u=>({id:u.id,email:u.email,name:u.name,role:u.role});
export async function createUser(db,{email,password,name,role='fan'}){
  const id=randomUUID(), passwordHash=await hashPassword(password);
  db.prepare('INSERT INTO users VALUES (?,?,?,?,?,?)').run(id,email,name,passwordHash,role,Date.now());
  return {id,email,name,role};
}
export function session(db,user){
  const token=randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(token),user.id,Date.now()+7*86400000);
  return {token,user:publicUser(user)};
}
export function authenticate(db,req){
  const token=req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
  if(!token)return null;
  return db.prepare('SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token_hash=? AND s.expires>?').get(digest(token),Date.now())??null;
}

export function revokeSession(db,req){const token=req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];if(token)db.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest(token));}
