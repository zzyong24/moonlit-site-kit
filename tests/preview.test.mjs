import test from 'node:test'
import assert from 'node:assert/strict'
import {setup,denied} from './common.mjs'
import {createKit} from '../src/index.mjs'
import {memory} from '../demo/fixture.mjs'

const yes={consent:true};
test('first visit shows free preview; no upload before explicit consent or when storage is blocked',async()=>{
  const {ai,db,input,platform}=await setup();
  assert.equal((await ai.eligibility(input.asset)).state,'available');
  await denied(ai.generate(input),'consent_required');
  platform.local={getItem:()=>null,setItem(){throw Error()}};
  await denied(ai.generate(input,yes),'storage_unavailable');
  assert.equal(db.hits.uploads,0)
})
test('only the selected JPEG and an allowed framing are accepted',async()=>{
  const {db,input,ai}=await setup();
  for(const edit of [{framing:'user prompt'},{image:new Blob(['xxxx'],{type:'image/jpeg'})},
    {image:new Blob(['xxxx'],{type:'image/png'})},{image:new Blob([new Uint8Array(5242881)],{type:'image/jpeg'})}]){
    await denied(ai.generate({...input,...edit},yes),'bad_frame')
  }
  assert.equal(db.hits.uploads,0)
})
test('trial cannot debit, upload twice, or restore a different crop; marker survives clearing local state',async()=>{
  const {db,ai,input,client,platform}=await setup();
  const result=await ai.generate(input,yes);
  assert.equal(result.image.type,'image/png');assert.equal((await ai.restore(input)).job,result.job);
  await denied(ai.restore({...input,framing:client.ai.framing[1]}),'no_saved_preview');
  await denied(ai.generate(input,yes),'already_used');
  db.now+=86400001;db.free.trial=1;
  assert.equal((await ai.eligibility(input.asset)).state,'used');
  const other=createKit(client,{...platform,local:memory()});
  await denied(other.ai.generate(input,yes),'already_used');
  assert.deepEqual([db.hits.uploads,db.hits.runs,db.hits.spends],[1,1,0]);
  assert.doesNotMatch(JSON.stringify(platform.local.entries()),/\/_ai\/in\/|image\/jpeg|data:|https:/)
})
test('paused sales and closed or unavailable AI stop before upload',async()=>{
  const {ai,input,db}=await setup();
  db.paused=true;await denied(ai.generate(input,yes),'sales_paused');db.paused=false;
  db.aiPaused=true;await denied(ai.generate(input,yes),'ai_paused');db.aiPaused=false;
  db.free.trial=0;await denied(ai.generate(input,yes),'no_allowance');assert.equal(db.hits.uploads,0)
})
test('paid lane requires unrefunded purchase, unlock and free daily slot, with no fallback debit',async()=>{
  const {db,ai,input,paid}=await setup(),opts={mode:'paid',consent:true};
  await denied(ai.generate(input,opts),'account_changed');
  await paid(1);db.ledger[0].refunded=1;
  await denied(ai.generate(input,opts),'paid_required');db.ledger[0].refunded=0;
  const result=await ai.generate(input,opts);assert.equal(result.mode,'paid');
  await denied(ai.generate(input,opts),'no_allowance');
  assert.equal(db.credits,3);assert.equal(db.hits.spends,1);
  db.account='other';await denied(ai.restore(input),'account_changed')
})
test('upload must return a local path with matching ID; changes to account or quota are checked again',async()=>{
  const {gf,db,ai,input}=await setup(),upload=gf.ai.upload;
  gf.ai.upload=async data=>({...await upload(data),url:'https://invalid.example/a.jpg'});
  await denied(ai.generate(input,yes),'invalid_upload');
  gf.ai.upload=async data=>{db.account='someone';return upload(data)};
  await denied(ai.generate(input,yes),'account_changed');
  gf.ai.upload=async data=>{db.free.trial=0;return upload(data)};
  await denied(ai.generate(input,yes),'no_allowance');assert.equal(db.hits.runs,0)
})
test('poll timeout and page return resume the original job and do not upload again',async()=>{
  const {db,ai,input,client,platform}=await setup();
  db.nextStatus='running';
  await denied(ai.generate(input,{...yes,attempts:2}),'resume_later');
  assert.equal(ai.saved('trial').state,'pending');
  const next=createKit(client,platform).ai;
  const job=[...db.jobs.values()][0];job.status='succeeded';
  assert.equal((await next.restore(input)).job,job.id);
  assert.equal(db.hits.runs,1);assert.equal(db.hits.uploads,1)
})
test('lost start response is not silently retried; explicit same-view replay uses original k',async()=>{
  const {db,ai,input,platform,route,client}=await setup();let lost=true;
  platform.fetch=async(path,opts)=>{
    const r=await route(path,opts);if(path==='/_ai/run'&&lost){lost=false;throw Error('lost')}return r
  };
  await denied(ai.generate(input,yes),'preview_unknown');
  assert.equal((await ai.eligibility(input.asset)).state,'unknown');
  await denied(ai.generate(input,yes),'preview_unknown');
  await denied(ai.generate({...input,framing:client.ai.framing[1]},{...yes,retry:true}),'other_preview_pending');
  const r=await ai.generate(input,{...yes,retry:true});
  assert.equal(db.hits.runs,1);assert.equal(db.replay.size,1);
  assert.equal(r.job,[...db.jobs.keys()][0])
})
test('slow or refused moderation never releases an output',async()=>{
  const {db,ai,input}=await setup();db.nextStatus='blocked';
  await denied(ai.generate(input,yes),'content_blocked');
  assert.equal(db.hits.outputs,0);assert.equal(db.marker,false);
  assert.equal(ai.saved('trial'),null)
})
test('foreign output, wrong job, swapped file and invalid image signatures are rejected',async()=>{
  const {db,ai,input,route,platform}=await setup();db.nextStatus='running';
  await denied(ai.generate(input,{...yes,attempts:1}),'resume_later');
  const job=[...db.jobs.values()][0];job.status='succeeded';
  const url=job.outputs[0].url;
  for(const path of ['https://other.example'+url,url+'?secret=1',url.replace('001-0','00f-0')]){
    job.outputs[0].url=path;await denied(ai.restore(input),'invalid_output')
  }
  assert.equal(db.hits.outputs,0);job.outputs[0].url=url;
  platform.fetch=async(path,opts)=>path.startsWith('/_ai/job/')?
    Response.json({job:{...job,tool:'other'}}):route(path,opts);
  await denied(ai.restore(input),'invalid_job');
  platform.fetch=route;db.output=new TextEncoder().encode('<html>error</html>');
  await denied(ai.restore(input),'invalid_output');assert.equal(db.marker,false)
})
test('an aborted request does not submit; a double click submits once',async()=>{
  const {db,ai,input}=await setup(),controller=new AbortController();controller.abort();
  await denied(ai.generate(input,{...yes,signal:controller.signal}),'stopped');
  const results=await Promise.allSettled([ai.generate(input,yes),ai.generate(input,yes)]);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'busy');assert.equal(db.hits.runs,1)
})
test('unavailable usage marker fails closed, rejected submission keeps no stale receipt',async()=>{
  const {db,ai,input,route,platform}=await setup();
  platform.fetch=async(path,opts)=>path.includes('tally')?Response.json({}):route(path,opts);
  await denied(ai.generate(input,yes),'usage_unavailable');assert.equal(db.hits.uploads,0);
  platform.fetch=async(path,opts)=>path==='/_ai/run'?Response.json({error:'free_network_used'},{status:409}):route(path,opts);
  await denied(ai.generate(input,yes),'free_network_used');assert.equal(ai.saved('trial'),null)
})
