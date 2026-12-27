import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
export function openDb(path){
  if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password_hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('fan','admin')),created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS balls(seq INTEGER PRIMARY KEY,match_id TEXT NOT NULL,innings INTEGER NOT NULL,over INTEGER NOT NULL,body TEXT NOT NULL,commentary TEXT NOT NULL,commentary_source TEXT NOT NULL DEFAULT 'template',created_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS balls_match_seq ON balls(match_id,seq);
  CREATE TABLE IF NOT EXISTS predictions(user_id TEXT NOT NULL REFERENCES users(id),match_id TEXT NOT NULL,innings INTEGER NOT NULL,over INTEGER NOT NULL,bucket TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending',points INTEGER,actual TEXT,created_at INTEGER NOT NULL,PRIMARY KEY(user_id,match_id,innings,over));
  CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY AUTOINCREMENT,match_id TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),text TEXT NOT NULL,created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS chat_attempts(user_id TEXT NOT NULL,created_at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS chat_rate ON chat_attempts(user_id,created_at);
  CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY AUTOINCREMENT,event TEXT NOT NULL,created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS innings_summaries(innings INTEGER PRIMARY KEY,highlights TEXT NOT NULL,source TEXT NOT NULL,seq INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,ref INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,available_at INTEGER NOT NULL,lease_until INTEGER,claim TEXT,UNIQUE(kind,ref));
  CREATE INDEX IF NOT EXISTS jobs_pending ON jobs(status,available_at);
  CREATE TABLE IF NOT EXISTS push_subscriptions(endpoint TEXT PRIMARY KEY,p256dh TEXT NOT NULL,auth TEXT NOT NULL,created_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS push_deliveries(seq INTEGER NOT NULL,endpoint TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(seq,endpoint));
  CREATE TABLE IF NOT EXISTS request_limits(key TEXT NOT NULL,at INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS request_limits_idx ON request_limits(key,at);
  `);
  return db;
}
export function transaction(db,fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
export function decodeBall(row){return {...JSON.parse(row.body),commentary:row.commentary,commentarySource:row.commentary_source};}
