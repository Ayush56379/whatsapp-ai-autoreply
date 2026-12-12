import pg from "pg";
import { BufferJSON } from "@whiskeysockets/baileys";
const { Pool } = pg;
let pool;
export function getPool(){ if(!pool){ if(!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required"); pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL.includes("localhost")?false:{rejectUnauthorized:false},options:"-c search_path=wa_autoreply,public",max:10,idleTimeoutMillis:30000}); } return pool; }
export async function migrate(){
 const p=getPool();
 await p.query("create schema if not exists wa_autoreply");
 await p.query(`
 CREATE TABLE IF NOT EXISTS whatsapp_accounts(id text primary key, name text not null, phone text, status text not null default 'disconnected', qr text, pairing_code text, last_seen timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
 CREATE TABLE IF NOT EXISTS wa_auth_creds(account_id text primary key references whatsapp_accounts(id) on delete cascade, data jsonb not null, updated_at timestamptz default now());
 CREATE TABLE IF NOT EXISTS wa_auth_keys(account_id text not null references whatsapp_accounts(id) on delete cascade, category text not null, key_id text not null, data jsonb not null, primary key(account_id,category,key_id));
 CREATE TABLE IF NOT EXISTS account_ai_settings(account_id text primary key references whatsapp_accounts(id) on delete cascade, provider text, model text, api_key text, base_url text, system_prompt text, max_reply_length int default 300, cooldown_seconds int default 0, enabled boolean default true, updated_at timestamptz default now());
 CREATE TABLE IF NOT EXISTS conversations(id bigserial primary key, account_id text not null references whatsapp_accounts(id) on delete cascade, jid text not null, display_name text, last_message text, last_message_at timestamptz default now(), unique(account_id,jid));
 CREATE TABLE IF NOT EXISTS messages(id bigserial primary key, account_id text not null references whatsapp_accounts(id) on delete cascade, wa_message_id text not null, jid text not null, direction text not null, body text, created_at timestamptz default now(), unique(account_id,wa_message_id));
 CREATE TABLE IF NOT EXISTS message_jobs(account_id text not null, wa_message_id text not null, status text not null default 'claimed', attempts int default 0, updated_at timestamptz default now(), primary key(account_id,wa_message_id));
 CREATE TABLE IF NOT EXISTS activity_logs(id bigserial primary key, account_id text, level text default 'info', event text not null, detail jsonb default '{}'::jsonb, created_at timestamptz default now());
 CREATE TABLE IF NOT EXISTS ai_usage(id bigserial primary key, account_id text, provider text, model text, created_at timestamptz default now());
 `);
}
export async function log(accountId,event,detail={},level="info"){ await getPool().query("insert into activity_logs(account_id,event,detail,level) values($1,$2,$3,$4)",[accountId,event,detail,level]).catch(()=>{}); }
export async function listAccounts(){return (await getPool().query("select id,name,phone,status,last_seen,created_at from whatsapp_accounts order by created_at")).rows;}
export async function getAccount(id){return (await getPool().query("select * from whatsapp_accounts where id=$1",[id])).rows[0]||null;}
export async function createAccount(id,name){return (await getPool().query("insert into whatsapp_accounts(id,name) values($1,$2) returning *",[id,name])).rows[0];}
export async function updateAccount(id,fields){const keys=Object.keys(fields); if(!keys.length)return; const sets=keys.map((k,i)=>`${k}=$${i+2}`).join(","); await getPool().query(`update whatsapp_accounts set ${sets},updated_at=now() where id=$1`,[id,...keys.map(k=>fields[k])]);}
export async function deleteAccount(id){await getPool().query("delete from whatsapp_accounts where id=$1",[id]);}
const parse=(v)=>JSON.parse(JSON.stringify(v),BufferJSON.reviver);
const stringify=(v)=>JSON.parse(JSON.stringify(v,BufferJSON.replacer));
export async function loadAuth(accountId,initAuthCreds){
 const p=getPool(); const c=(await p.query("select data from wa_auth_creds where account_id=$1",[accountId])).rows[0];
 const creds=c?parse(c.data):initAuthCreds();
 if(!c) await p.query("insert into wa_auth_creds(account_id,data) values($1,$2) on conflict(account_id) do nothing",[accountId,stringify(creds)]);
 return {creds,keys:{get:async(type,ids)=>{const out={}; if(!ids.length)return out; const rows=(await p.query("select key_id,data from wa_auth_keys where account_id=$1 and category=$2 and key_id=any($3)",[accountId,type,ids])).rows; for(const row of rows)out[row.key_id]=parse(row.data); return out;},set:async(data)=>{const client=await p.connect();try{await client.query("begin");for(const [type,entries] of Object.entries(data)){for(const [id,value] of Object.entries(entries)){if(value==null)await client.query("delete from wa_auth_keys where account_id=$1 and category=$2 and key_id=$3",[accountId,type,id]);else await client.query("insert into wa_auth_keys(account_id,category,key_id,data) values($1,$2,$3,$4) on conflict(account_id,category,key_id) do update set data=excluded.data",[accountId,type,id,stringify(value)]);}}await client.query("commit");}catch(e){await client.query("rollback");throw e;}finally{client.release();}}}};
}
export async function saveCreds(accountId,creds){await getPool().query("insert into wa_auth_creds(account_id,data) values($1,$2) on conflict(account_id) do update set data=excluded.data,updated_at=now()",[accountId,stringify(creds)]);}
export async function saveMessage(accountId,waId,jid,direction,body,name){const r=await getPool().query("insert into messages(account_id,wa_message_id,jid,direction,body) values($1,$2,$3,$4,$5) on conflict do nothing returning id",[accountId,waId,jid,direction,body]); if(r.rowCount)await getPool().query("insert into conversations(account_id,jid,display_name,last_message,last_message_at) values($1,$2,$3,$4,now()) on conflict(account_id,jid) do update set display_name=coalesce(excluded.display_name,conversations.display_name),last_message=excluded.last_message,last_message_at=now()",[accountId,jid,name||null,body]); return !!r.rowCount;}
export async function claimJob(accountId,id){const r=await getPool().query("insert into message_jobs(account_id,wa_message_id,status) values($1,$2,'claimed') on conflict do nothing returning wa_message_id",[accountId,id]);return !!r.rowCount;}
export async function finishJob(accountId,id,status){await getPool().query("update message_jobs set status=$3,attempts=attempts+1,updated_at=now() where account_id=$1 and wa_message_id=$2",[accountId,id,status]);}
export async function getAISettings(id){const r=await getPool().query("select * from account_ai_settings where account_id=$1",[id]);return r.rows[0]||{provider:process.env.DEFAULT_PROVIDER||"openrouter",model:process.env.DEFAULT_MODEL||"openrouter/free",system_prompt:process.env.DEFAULT_PROMPT||"",max_reply_length:Number(process.env.DEFAULT_REPLY_LENGTH||300),cooldown_seconds:Number(process.env.DEFAULT_COOLDOWN_SECONDS||0),enabled:true};}
export async function putAISettings(id,s){const cur=await getAISettings(id);const v={...cur,...s};await getPool().query(`insert into account_ai_settings(account_id,provider,model,api_key,base_url,system_prompt,max_reply_length,cooldown_seconds,enabled) values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict(account_id) do update set provider=excluded.provider,model=excluded.model,api_key=excluded.api_key,base_url=excluded.base_url,system_prompt=excluded.system_prompt,max_reply_length=excluded.max_reply_length,cooldown_seconds=excluded.cooldown_seconds,enabled=excluded.enabled,updated_at=now()`,[id,v.provider,v.model,v.api_key,v.base_url,v.system_prompt,v.max_reply_length,v.cooldown_seconds,v.enabled]);return await getAISettings(id);}
export async function getMessages(id,limit=100){return (await getPool().query("select * from messages where account_id=$1 order by created_at desc limit $2",[id,limit])).rows;}
export async function getConversations(id){return (await getPool().query("select * from conversations where account_id=$1 order by last_message_at desc",[id])).rows;}
export async function getLogs(id,limit=100){return (await getPool().query("select * from activity_logs where account_id=$1 order by created_at desc limit $2",[id,limit])).rows;}
export async function stats(){const p=getPool();const a=await p.query("select count(*)::int total,count(*) filter(where status='connected')::int connected from whatsapp_accounts");const m=await p.query("select count(*)::int total from messages");return {...a.rows[0],messages:m.rows[0].total};}
