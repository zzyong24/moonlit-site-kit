// Per-site GeFeiSites custom generation service. No browser endpoint or callbacks.
// Each accepted job consumes one reservation even when a provider fails.
export function createRelay(config, fetcher=(...args)=>globalThis.fetch(...args)){
const {slug:CONNECTION, siteId:SITE, host:DOMAIN, model:MODEL, limits, prompts:PROMPTS}=structuredClone(config);
const DAILY=limits.daily, TOTAL=limits.total, LIFETIME=20*60000, STALE=55000;
const REVIEW='kie/nsfw-moderation';
if(!/^s_[a-z0-9]{6,28}$/.test(SITE)||!/^[a-z][a-z0-9-]{1,18}[a-z0-9]$/.test(CONNECTION)||
   MODEL!=='gpt-image-2-image-to-image'||!Array.isArray(PROMPTS)||!PROMPTS.length||
   !Number.isSafeInteger(TOTAL)||!Number.isSafeInteger(DAILY)||DAILY<1||TOTAL<DAILY)
 throw new Error('invalid_relay_settings');
const table='gfkit_'+SITE;
const PREFIX = 'gfs-' + SITE + '-';
const KEY = /^j[0-9a-f]{18}$/;

const IA = 'https://api.kie.ai/api/v1/jobs/';
const enc = new TextEncoder();
const bytes = s=>enc.encode(s);
const hex = a=>Array.from(new Uint8Array(a),n=>n.toString(16).padStart(2,'0')).join('');
const digest = async s=>hex(await crypto.subtle.digest('SHA-256',bytes(s)));
const reply = (data,status=200)=>Response.json(data,{status,headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow, noarchive','referrer-policy':'no-referrer'}});
const denied = (status=403,code='denied')=>reply({error:{code,message:code}},status);
const job = (id,status='processing',extra={})=>reply({generation:{id,status,...extra}},status==='processing'?202:200);
const fail = id=>job(id,'failed',{error_code:'NOT_CLEARED',error_message:'No approved image was available.'});
const ok = (id,url)=>job(id,'succeeded',{result:{assets:[{url,type:'image'}]}});
function assert(condition) { if(!condition)throw new Error('invalid'); }
function inputOK(src){
 if(typeof src!=='string'||src.length>DOMAIN.length+60||!src.startsWith('https://'+DOMAIN+'/_ai/in/'))return false;
 return /^[0-9A-Za-z_-]{22}\.(jpg|png|webp)$/.test(src.slice(('https://'+DOMAIN+'/_ai/in/').length));
}
function outputOK(url) {
 if(typeof url!=='string'||url.length>3000||/[\s\\]/.test(url))return false;
 try{
   const p=new URL(url);
   return p.protocol==='https:'&&!p.port&&!p.username&&!p.password&&!p.hash &&
       ['tempfile.aiquickdraw.com','tempfile.redpandaai.co','tempfile.kie.ai'].includes(p.hostname) &&
       p.pathname.length>8 && /\.(png|jpg|jpeg|webp)$/i.test(p.pathname);
 }catch{return false}
}
async function secretKey(auth,id){
 const key=await crypto.subtle.importKey('raw',bytes(auth),'HKDF',false,['deriveKey']);
 return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:bytes(id),info:bytes('gfkit:reference:v1:'+SITE+':'+DOMAIN)},key,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
async function seal(auth,id,value) {
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes(id)},await secretKey(auth,id),bytes(value));
 return btoa(String.fromCharCode(...iv,...new Uint8Array(data)));
}
async function open(auth,id,record){
 const data=Uint8Array.from(atob(record),c=>c.charCodeAt(0));
 return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:bytes(id)},await secretKey(auth,id),data.slice(12)));
}
async function requestKie(env,method,path,body) {
 const r=await fetcher(IA+path,{method,headers:{Authorization:'Bearer '+env.KIE_API_KEY,'Content-Type':'application/json'},redirect:'error',signal:AbortSignal.timeout(14000),body:body?JSON.stringify(body):undefined});
 if(!r.ok)throw new Error('provider');
 const v=await r.json();
 assert(v?.code===200&&v?.data&&typeof v.data==='object');
 return v.data;
}
async function startKie(env,model,input) {
 const d=await requestKie(env,'POST','createTask',{model,input});
 assert(typeof d.taskId==='string'&&/^[a-zA-Z0-9_-]{6,120}$/.test(d.taskId));
 return d.taskId;
}
async function details(env,id,model){
 const d=await requestKie(env,'GET','recordInfo?taskId='+encodeURIComponent(id));
 assert(d.taskId===id&&(!d.model||d.model===model));
 if(['waiting','queued','queuing','generating','processing','pending','running'].includes(d.state))return null;
 if(d.state!=='success')return false;
 const value=typeof d.resultJson==='string'?JSON.parse(d.resultJson):d.resultJson;
 return value&&typeof value==='object'?value:false;
}
function verdict(result){
 const x=result?.resultObject;
 const pass=!!x&&x.status==='succeeded'&&x.code===200&&x.suggestion==='pass'&&x.nsfw_level==='none'&&!x.minor_blocked &&
  (!x.details?.image?.nsfw_level||x.details.image.nsfw_level==='none')&&(!Array.isArray(x.reasons)||!x.reasons.length);
 const label=z=>typeof z==='string'&&/^[a-zA-Z0-9._-]{1,60}$/.test(z)?z:null;
 return {pass,record:JSON.stringify({time:Date.now(),mode:'strict',provider:'kie',version:label(x?.model_version),suggestion:label(x?.suggestion),level:label(x?.nsfw_level),minorBlocked:!!x?.minor_blocked,pass})};
}
const SCHEMA="CREATE TABLE IF NOT EXISTS __jobs__(id TEXT PRIMARY KEY, stamped INTEGER NOT NULL, changed INTEGER NOT NULL, bucket INTEGER NOT NULL, fingerprint TEXT NOT NULL, stage TEXT NOT NULL, lane TEXT NOT NULL, framing INTEGER NOT NULL, sealed TEXT NOT NULL, input_task TEXT, generation_task TEXT, output_task TEXT, input_verdict TEXT, output_verdict TEXT, reason TEXT)";
function q(db,sql,...args){
 const stmt=db.prepare(sql.replaceAll('__jobs__',table));
 return args.length?stmt.bind(...args):stmt
}
const read=(db,id)=>q(db,'SELECT * FROM __jobs__ WHERE id=?',id).first();
const change=async(db,sql,...params)=>((await q(db,sql,...params).run()).meta.changes===1);
async function init(db,now){
 await q(db,SCHEMA).run();
 // Never persist plaintext input or output URLs. Discard encrypted locators on failure
 // and when aged out, including jobs abandoned by the client.
 await q(db,"UPDATE __jobs__ SET sealed='', stage=CASE WHEN stage='ready' THEN 'expired' ELSE 'failed' END WHERE sealed<>'' AND stamped<?",now-LIFETIME).run();
}
const stages=['input','generate','output'];
async function finishFail(db,id,stage,reason){
 await change(db,"UPDATE __jobs__ SET stage='failed',changed=?,reason=?,sealed='' WHERE id=? AND stage=?",Date.now(),reason,id,stage);
 return fail(id);
}
async function start(db,env,auth,id,v){
 const inp=v?.input, prompt=inp?.prompt, framing=PROMPTS.indexOf(prompt);
 if(v?.endpoint!=='image-to-image'||v.model!==MODEL||!inp||inp.allowance!=='true')return denied(409,'allowance_only');
 const lane=inp.lane, rule=['trial','paid'].includes(lane)&&limits[lane];
 if(!rule||!Number.isSafeInteger(rule.daily)||rule.daily<1)return denied(403,'lane_disabled');
 if(Object.keys(inp).sort().join('|')!=='allowance|aspect_ratio|input_urls|lane|prompt|resolution'||framing<0||inp.resolution!=='1K'||inp.aspect_ratio!=='auto'||!Array.isArray(inp.input_urls)||inp.input_urls.length!==1||!inputOK(inp.input_urls[0]))return denied(400,'unsupported_request');
 const src=inp.input_urls[0], now=Date.now(), bucket=Math.floor(now/86400000);
 const fp=await digest(JSON.stringify([SITE,lane,prompt,src]));
 const sealed=await seal(auth,id,src);
 // One D1 statement serializes simultaneous insertions, including two requests
 // with different IDs at the last available slot.
 const inserted=await change(db,`INSERT OR IGNORE INTO __jobs__
   (id,stamped,changed,bucket,fingerprint,stage,framing,sealed,lane)
   SELECT ?,?,?,?,?,'starting',?,?,?
   WHERE (SELECT COUNT(*) FROM __jobs__ WHERE bucket=?)<?
     AND (SELECT COUNT(*) FROM __jobs__)<?
     AND (SELECT COUNT(*) FROM __jobs__ WHERE lane=? AND bucket=?)<?
     AND (SELECT COUNT(*) FROM __jobs__ WHERE lane=?)<?`,
   id,now,now,bucket,fp,framing,sealed,lane,bucket,DAILY,TOTAL,lane,bucket,rule.daily,lane,rule.total??TOTAL);
 if(!inserted){
   const prev=await read(db,id);
   if(!prev)return denied(429,'limit_reached');
   if(prev.fingerprint!==fp)return denied(409,'different_request');
   return job(id);
 }
 try{
   const tid=await startKie(env,REVIEW,{scene:'strict',image_url:src});
   assert(await change(db,"UPDATE __jobs__ SET stage='input',input_task=?,changed=? WHERE id=? AND stage='starting'",tid,Date.now(),id));
   return job(id);
 }catch{return finishFail(db,id,'starting','input_not_started')}
}
async function poll(db,env,auth,id){
 const row=await read(db,id);
 if(!row)return denied(404,'not_found');
 const stage=row.stage,now=Date.now();
 if(['failed','expired'].includes(stage))return fail(id);
 if(now-row.stamped>LIFETIME)return finishFail(db,id,stage,'expired');
 if(stage==='ready'){
   const url=await open(auth,id,row.sealed);
   if(!outputOK(url)||JSON.parse(row.input_verdict)?.pass!==true||JSON.parse(row.output_verdict)?.pass!==true)return fail(id);
   return ok(id,url);
 }
 if(!stages.includes(stage))return now-row.changed>STALE?finishFail(db,id,stage,'abandoned'):job(id);
 let result;
 try{
   const tid=stage==='input'?row.input_task:stage==='generate'?row.generation_task:row.output_task;
   result=await details(env,tid,stage==='generate'?MODEL:REVIEW);
 }catch{return job(id)} // temporary lookup failure: never resubmit
 if(result===null)return job(id);
 if(result===false)return finishFail(db,id,stage,'provider_error');
 const lock='claim_'+stage;
 if(!await change(db,'UPDATE __jobs__ SET stage=?,changed=? WHERE id=? AND stage=?',lock,now,id,stage))return job(id);
 try{
   if(stage==='generate'){
     const urls=result.resultUrls;
     assert(Array.isArray(urls)&&urls.length===1&&outputOK(urls[0]));
     const sealed=await seal(auth,id,urls[0]);
     const tid=await startKie(env,REVIEW,{scene:'strict',image_url:urls[0]});
     assert(await change(db,"UPDATE __jobs__ SET stage='output',sealed=?,output_task=?,changed=? WHERE id=? AND stage=?",sealed,tid,Date.now(),id,lock));
     return job(id);
   }
   const scan=verdict(result);
   const col=stage==='input'?'input_verdict':'output_verdict';
   assert(await change(db,'UPDATE __jobs__ SET '+col+'=? WHERE id=? AND stage=?',scan.record,id,lock));
   if(!scan.pass)return finishFail(db,id,lock,stage+'_not_cleared');
   const uri=await open(auth,id,row.sealed);
   if(stage==='input'){
     assert(inputOK(uri)&&PROMPTS[row.framing]);
     assert(row.fingerprint===await digest(JSON.stringify([SITE,row.lane,PROMPTS[row.framing],uri])));
     const tid=await startKie(env,MODEL,{input_urls:[uri],prompt:PROMPTS[row.framing],aspect_ratio:'auto',resolution:'1K'});
     assert(await change(db,"UPDATE __jobs__ SET stage='generate',sealed='',generation_task=?,changed=? WHERE id=? AND stage=?",tid,Date.now(),id,lock));
     return job(id);
   }
   assert(stage==='output'&&outputOK(uri)&&JSON.parse(row.input_verdict)?.pass===true);
   assert(await change(db,"UPDATE __jobs__ SET stage='ready',changed=? WHERE id=? AND stage=?",Date.now(),id,lock));
   return ok(id,uri);
 }catch{return finishFail(db,id,lock,'unverified_'+stage)}
}
async function handle(req,env) {
 const url=new URL(req.url),path=url.pathname,db=env.TASKS;
 if(url.protocol!=='https:'||url.search||req.headers.has('origin')||req.headers.has('cookie'))return denied(404);
 if(path==='/health'&&req.method==='GET')return reply({service:CONNECTION});
 const auth=req.headers.get('authorization')||'';
 if(!/^Bearer [\w-]{40,100}$/.test(auth)||!env.AUTH_SHA256||env.AUTH_SHA256!==await digest(auth.slice(7)))return denied(401);
 if(!db||!env.KIE_API_KEY)return denied(503,'configuration');
 if(path==='/v1/status'&&req.method==='GET'){
   await init(db,Date.now());
   const stats=await q(db,"SELECT COUNT(*) AS total, COUNT(CASE WHEN bucket=? THEN 1 END) AS today, COUNT(CASE WHEN stage IN ('ready','expired') THEN 1 END) AS accepted FROM __jobs__",Math.floor(Date.now()/86400000)).first();
   return reply({service:CONNECTION,enabled:env.GENERATION_ENABLED==='yes',limits,stats});
 }
 // The switch stops new reservations. Existing requests may finish when "drain" is set.
 if(env.GENERATION_ENABLED!=='yes'&&!(env.GENERATION_ENABLED==='drain'&&req.method==='GET'))
   return denied(503,'not_enabled');
 if(path==='/v1/generations'&&req.method==='POST'){
   const idem=req.headers.get('idempotency-key')||'',id=idem.slice(PREFIX.length);
   if(!idem.startsWith(PREFIX)||!KEY.test(id)||!/^application\/json\b/i.test(req.headers.get('content-type')||'')||Number(req.headers.get('content-length')||0)>12000)return denied(400,'invalid_request');
   let v;
   try{const raw=await req.text();if(raw.length>12000)return denied(413);v=JSON.parse(raw)}catch{return denied(400)}
   await init(db,Date.now());
   return start(db,env,auth,id,v);
 }
 if(path.startsWith('/v1/generations/')&&req.method==='GET'){
   const id=path.slice('/v1/generations/'.length);
   if(!KEY.test(id))return denied(404);
   await init(db,Date.now());return poll(db,env,auth,id);
 }
 return denied(404);
}
return { async fetch(request,env) {try{return await handle(request,env)}catch{return denied(503,'unavailable')}} };
}
