import makeWASocket,{DisconnectReason,initAuthCreds,fetchLatestBaileysVersion,Browsers} from "@whiskeysockets/baileys";
import P from "pino";
import QRCode from "qrcode";
import {loadAuth,saveCreds,updateAccount,getAccount,listAccounts,deleteAccount,saveMessage,claimJob,finishJob,getAISettings,getMessages,log} from "./db.js";
import {generateReply} from "./ai.js";
const sessions=new Map(),connecting=new Map(),cooldowns=new Map();
const logger=P({level:"silent"});
function textOf(m){const x=m.message||{};return x.conversation||x.extendedTextMessage?.text||x.imageMessage?.caption||x.videoMessage?.caption||x.documentMessage?.caption||x.buttonsResponseMessage?.selectedDisplayText||x.listResponseMessage?.title||"";}
export function getSession(id){return sessions.get(id)||null;}
export async function connectAccount(id){
 if(connecting.has(id))return connecting.get(id);
 const task=(async()=>{
  const account=await getAccount(id);if(!account)throw new Error("Account not found");
  const old=sessions.get(id);if(old?.sock){try{old.sock.ev.removeAllListeners();old.sock.end(undefined);}catch{}}
  const auth=await loadAuth(id,initAuthCreds);
  const {version}=await fetchLatestBaileysVersion();
  const sock=makeWASocket({version,logger,browser:Browsers.ubuntu("Chrome"),auth:{creds:auth.creds,keys:auth.keys},printQRInTerminal:false,markOnlineOnConnect:true,syncFullHistory:false,connectTimeoutMs:60000,defaultQueryTimeoutMs:60000});
  const state={sock,qr:null,qrData:null,status:"connecting",phone:account.phone||null,startedAt:Date.now(),retry:0};sessions.set(id,state);
  sock.ev.on("creds.update",()=>saveCreds(id,auth.creds).catch(e=>log(id,"auth_save_error",{message:e.message},"error")));
  sock.ev.on("connection.update",async u=>{
   if(u.qr){state.qr=u.qr;state.qrData=await QRCode.toDataURL(u.qr).catch(()=>null);state.status="qr";await updateAccount(id,{status:"qr",qr:state.qrData});}
   if(u.connection==="connecting"){state.status="connecting";await updateAccount(id,{status:"connecting"});}
   if(u.connection==="open"){state.status="connected";state.qr=null;state.qrData=null;state.phone=sock.user?.id?.split(":")[0]?.split("@")[0]||state.phone;await updateAccount(id,{status:"connected",phone:state.phone,qr:null,last_seen:new Date()});await log(id,"connected",{phone:state.phone});}
   if(u.connection==="close"){state.status="disconnected";await updateAccount(id,{status:"disconnected",qr:null});const code=u.lastDisconnect?.error?.output?.statusCode;await log(id,"connection_closed",{code});if(code!==DisconnectReason.loggedOut && sessions.get(id)===state){const wait=Math.min(60000,2000*Math.pow(2,Math.min(state.retry++,5)));setTimeout(()=>{if(sessions.get(id)===state)connectAccount(id).catch(e=>log(id,"reconnect_error",{message:e.message},"error"));},wait);}}
  });
  sock.ev.on("messages.upsert",async({messages,type})=>{
   if(type!=="notify")return;
   for(const m of messages){try{
    if(!m.message||m.key.fromMe)continue;
    const jid=m.key.remoteJid||"";if(!jid.endsWith("@s.whatsapp.net")||jid==="status@broadcast")continue;
    const body=textOf(m).trim();if(!body)continue;
    const waId=m.key.id;if(!waId||!(await claimJob(id,waId)))continue;
    const sender=m.pushName||jid.split("@")[0];await saveMessage(id,waId,jid,"in",body,sender);
    const settings=await getAISettings(id);if(!settings.enabled){await finishJob(id,waId,"ignored");continue;}
    const ck=id+":"+jid;const now=Date.now();const until=cooldowns.get(ck)||0;if(now<until){await finishJob(id,waId,"cooldown");continue;}
    const seconds=Math.max(0,Number(settings.cooldown_seconds||0));if(seconds)cooldowns.set(ck,now+seconds*1000);
    const history=(await getMessages(id,10)).filter(x=>x.jid===jid).reverse();
    const reply=await generateReply(id,settings,body,history.slice(0,-1));
    if(sessions.get(id)!==state||state.status!=="connected")throw new Error("WhatsApp socket changed before reply");
    await sock.sendMessage(jid,{text:reply});
    await saveMessage(id,"out:"+waId,jid,"out",reply,sender);await finishJob(id,waId,"sent");await log(id,"reply_sent",{jid,waId});
   }catch(e){await finishJob(id,m.key?.id||"unknown","failed").catch(()=>{});await log(id,"message_processing_error",{message:e.message},"error");}}
  });
  return {id,status:state.status};
 })().finally(()=>connecting.delete(id));
 connecting.set(id,task);return task;
}
export async function disconnectAccount(id){const s=sessions.get(id);if(s){sessions.delete(id);try{s.sock.ev.removeAllListeners();s.sock.end(undefined);}catch{}}await updateAccount(id,{status:"disconnected",qr:null});await log(id,"disconnected");return {id,status:"disconnected"};}
export async function restoreAll(){const accounts=await listAccounts();for(const a of accounts){const auth=await getAccount(a.id);if(auth){connectAccount(a.id).catch(e=>log(a.id,"restore_error",{message:e.message},"error"));}}}
export async function accountStatus(id){const a=await getAccount(id);if(!a)return null;const s=sessions.get(id);return {id,name:a.name,phone:s?.phone||a.phone,status:s?.status||a.status,qr:s?.qrData||a.qr||null,connected:s?.status==="connected",uptime:s?.startedAt?Math.floor((Date.now()-s.startedAt)/1000):0};}
export async function reconnectAccount(id){await disconnectAccount(id);return connectAccount(id);}
