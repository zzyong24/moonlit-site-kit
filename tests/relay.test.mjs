import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createHash,randomBytes} from 'node:crypto'
import {createRelay} from '../worker/relay.mjs'
import {compile} from '../src/config.mjs'
import paint from '../examples/paint.json' with {type:'json'}
import pets from '../examples/portraits.json' with {type:'json'}

function database(t){
  const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
  return {sqlite,prepare(sql){
    const s=sqlite.prepare(sql);
    const stmt=params=>({bind:(...args)=>stmt(args),first:async()=>s.get(...params),
      run:async()=>({meta:{changes:Number(s.run(...params).changes)}})});
    return stmt([])
  }}
}
function sandbox(t,config=paint,db=database(t)){
  const {server}=compile(config);
  const auth=randomBytes(32).toString('hex');
  const env={GENERATION_ENABLED:'yes',TASKS:db,AUTH_SHA256:createHash('sha256').update(auth).digest('hex'),
    KIE_API_KEY:randomBytes(22).toString('hex')};
  const fixture={calls:[],bad:'',jobs:new Map(),url:'https://tempfile.kie.ai/example/output.png'};
  const serverUrl='https://kit.invalid';
  const relay=createRelay(server,async(url,opts)=>{
    assert.equal(new URL(url).origin,'https://api.kie.ai');
    assert.equal(opts.headers.Authorization,'Bearer '+env.KIE_API_KEY);
    assert.equal(opts.redirect,'error');
    if(opts.method==='POST'){
      const {input,model}=JSON.parse(opts.body);
      const stage=model==='kie/nsfw-moderation'?(input.image_url===fixture.url?'output':'input'):'generate';
      fixture.calls.push(stage);
      if(fixture.bad==='lost-'+stage)throw Error('disconnected');
      const blocked=fixture.bad===stage;
      const taskId='task-'+(fixture.jobs.size+1);
      const result=stage==='generate'?{resultUrls:[fixture.url]}:
        {resultObject:{status:'succeeded',code:200,suggestion:blocked?'block':'pass',
          nsfw_level:blocked?'high':'none',reasons:[],minor_blocked:false}};
      fixture.jobs.set(taskId,{model,taskId,state:'success',resultJson:JSON.stringify(result)});
      return Response.json({code:200,data:{taskId}})
    }
    if(fixture.bad==='wait')return new Response('busy',{status:503});
    const taskId=new URL(url).searchParams.get('taskId');
    return Response.json({code:200,data:fixture.jobs.get(taskId)})
  });
  const input={allowance:'true',lane:'trial',prompt:server.prompts[0],resolution:'1K',aspect_ratio:'auto',
    input_urls:['https://'+server.host+'/_ai/in/'+'a'.repeat(22)+'.jpg']};
  const jid=i=>'j'+String(i).padStart(18,'0');
  const request=(path,body,head={})=>relay.fetch(new Request(serverUrl+path,{
    method:body?'POST':'GET',
    headers:{authorization:'Bearer '+auth,'content-type':'application/json',...head},
    body:body?JSON.stringify(body):null
  }),env);
  const start=(i=1,edit={},h={})=>request('/v1/generations',{endpoint:'image-to-image',
    model:server.model,input:{...input,...edit}},{'idempotency-key':'gfs-'+server.siteId+'-'+jid(i),...h});
  const poll=async(i=1)=>(await request('/v1/generations/'+jid(i))).json();
  const rows=()=>db.sqlite.prepare('SELECT * FROM gfkit_'+server.siteId).all();
  return {env,fixture,start,poll,rows,request,db,server}
}
test('relay default off, rejects browser calls, missing auth, another site ID, forged lane and non-allowance',async t=>{
  const {env,start,fixture,request}=sandbox(t);
  assert.equal((await request('/health',null,{authorization:''})).status,200);
  assert.equal((await start(1,{},{origin:'https://paint.example'})).status,404);
  assert.equal((await start(1,{},{authorization:''})).status,401);
  assert.equal((await start(1,{},{'idempotency-key':'gfs-s_othersite-j'+'a'.repeat(18)})).status,400);
  assert.equal((await start(1,{allowance:'false'})).status,409);
  assert.equal((await start(1,{lane:'anything'})).status,403);
  delete env.GENERATION_ENABLED;assert.equal((await start()).status,503);
  assert.deepEqual(fixture.calls,[])
})
test('fixed model parameters and one site-owned image only; foreign inputs never reach Kie',async t=>{
  const {start,fixture}=sandbox(t);
  for(const edit of [{resolution:'4K'},{prompt:'edited'},{input_urls:['https://pet.example/_ai/in/'+'a'.repeat(22)+'.jpg']},
    {input_urls:['http://paint.example/x']},{input_urls:[]},{link:'custom'}])
    assert.equal((await start(1,edit)).status,400);
  assert.deepEqual(fixture.calls,[])
})
test('idempotent generation; stage locks stop double submits, sealed locators expire',async t=>{
  const {start,poll,rows,fixture,db,server}=sandbox(t);
  const attempts=await Promise.all([start(),start(),start()]);
  assert.ok(attempts.every(x=>x.status===202));
  assert.equal((await start(1,{lane:'paid'})).status,409);
  assert.deepEqual(fixture.calls,['input']);
  assert.doesNotMatch(JSON.stringify(rows()),/https:|_ai\/in|paint\.example/);
  await Promise.all([poll(),poll()]);await Promise.all([poll(),poll()]);
  const output=await poll();
  assert.equal(output.generation.result.assets[0].url,fixture.url);
  assert.equal((await poll()).generation.status,'succeeded');
  assert.deepEqual(fixture.calls,['input','generate','output']);
  assert.doesNotMatch(JSON.stringify(rows()),/https:|tempfile\.|paint\.example/);
  db.sqlite.exec('UPDATE gfkit_'+server.siteId+' SET stamped=0');
  assert.equal((await poll()).generation.status,'failed');assert.equal(rows()[0].sealed,'')
})
test('last available slot is reserved atomically; no ambiguous upstream retry',async t=>{
  const config=structuredClone(paint);
  config.ai.trial.daily=1;config.ai.budget.daily=1;config.ai.paid=null;
  const {start,fixture,rows}=sandbox(t,config);
  fixture.bad='lost-input';
  const batch=await Promise.all([start(1),start(2),start(3)]);
  assert.equal(batch.filter(x=>x.status===429).length,2);
  assert.equal(rows().length,1);assert.equal(rows()[0].stage,'failed');
  await start(Number(rows()[0].id.slice(1)));
  assert.equal((await start(5,{lane:'paid'})).status,403);
  assert.deepEqual(fixture.calls,['input'])
})
test('trial and global caps remain separate, including across UTC days',async t=>{
  const config=structuredClone(paint);
  config.ai.trial.total=2;config.ai.budget.total=4;
  const {start,db,server,rows}=sandbox(t,config);
  for(let i=1;i<=2;i++)assert.equal((await start(i)).status,202);
  assert.equal((await start(3)).status,429);
  assert.equal((await start(4,{lane:'paid'})).status,202);
  assert.equal((await start(5,{lane:'paid'})).status,429);
  db.sqlite.exec('UPDATE gfkit_'+server.siteId+' SET bucket=bucket-1');
  assert.equal((await start(3)).status,429);
  assert.equal((await start(5,{lane:'paid'})).status,202);
  assert.equal((await start(6,{lane:'paid'})).status,429);
  assert.equal(rows().length,4)
})
for(const stage of ['input','output','lost-generate','lost-output']){
  test('fail closed: '+stage,async t=>{
    const {start,poll,fixture,rows}=sandbox(t);fixture.bad=stage;
    await start();for(let i=0;i<4;i++)assert.ok(!(await poll()).generation.result);
    assert.equal(rows()[0].sealed,'');assert.equal(rows()[0].stage,'failed');
    assert.equal(fixture.calls.filter(x=>x==='generate').length,stage==='input'?0:1)
  })
}
test('failed lookup resumes without new submit, only approved output hosts are accepted',async t=>{
  const {start,poll,fixture,env}=sandbox(t);
  await start();fixture.bad='wait';assert.equal((await poll()).generation.status,'processing');
  assert.deepEqual(fixture.calls,['input']);fixture.bad='';fixture.url='https://third.example/v/foreign.png';
  env.GENERATION_ENABLED='drain';
  assert.equal((await start(2)).status,503);
  await poll();assert.equal((await poll()).generation.status,'failed');
  assert.deepEqual(fixture.calls,['input','generate'])
})
test('two site IDs sharing a test database keep budgets, rows, secrets and status separate',async t=>{
  const a=sandbox(t),b=sandbox(t,pets,a.db);
  await a.start();assert.equal((await b.poll()).error.code,'not_found');
  await b.start();assert.equal(a.rows().length,1);assert.equal(b.rows().length,1);
  assert.notEqual(a.rows()[0].fingerprint,b.rows()[0].fingerprint);
  const status=await (await a.request('/v1/status')).json();
  assert.equal(status.stats.today,1);
  assert.doesNotMatch(JSON.stringify(status),/https:|sealed|API_KEY|fingerprint/)
})
