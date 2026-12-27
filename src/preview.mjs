// Generation is deliberately separate from spending download credits.
export function createPreview(rt, pay) {
  const {cfg,api,storage,now,guard,json,request,fail,hash,lock,sleep,base,validKey}=rt;
  const a=cfg.ai;if(!a)return null;
  const validJob=id=>typeof id==='string'&&/^j[0-9a-f]{18}$/.test(id);
  const day=86400000;
  const trialSlot=storage('trial',true);
  const paidSlot=storage('enhanced',true);
  const markerPath='/_p/'+a.game+'/tally';
  const slot=mode=>mode==='trial'?trialSlot:paidSlot;
  function read(mode){
    const s=slot(mode),r=s.read();
    if(!r)return null;
    if(mode==='trial'&&r==='used')return {used:true};
    if(!r||r.mode!==mode||!Number.isSafeInteger(r.at)||r.at>now()+60000||
       !/^[a-f0-9]{64}$/.test(r.view)||typeof r.owner!=='string'||
       !/^[a-f0-9]{32}$/.test(r.k)||(r.job!==''&&!validJob(r.job)))fail('bad_preview_cache');
    if(r.at+day<now()){
      if(mode==='trial'&&r.used){s.write('used');return {used:true}}
      s.write(null);return null
    }
    return r
  }
  async function marker(set=false){
    const v=set?await json(markerPath,{scope:'all',field:'used',choice:'yes'}):
      await json(markerPath+'?scope=all');
    if(v?.game!==a.game||v.scope!=='all')fail('usage_unavailable');
    if(set){if(v.mine!=='yes')fail('usage_unavailable');return true}
    if(!v.fields||typeof v.fields!=='object'||v.truncated||!Number.isSafeInteger(v.players))fail('usage_unavailable');
    return Object.hasOwn(v.fields,'used')
  }
  async function viewOf(input){
    validKey(input?.asset);
    const {image,framing}=input;
    if(!a.framing.includes(framing)||!(image instanceof Blob)||image.type!=='image/jpeg'||
       image.size<4||image.size>5*1024*1024)fail('bad_frame');
    const header=new Uint8Array(await image.slice(0,3).arrayBuffer());
    if(header[0]!==255||header[1]!==216||header[2]!==255)fail('bad_frame');
    return hash(JSON.stringify([input.asset,framing,await hash(image)]))
  }
  async function check(asset,mode,owner,checkQuota){
    const tool=a[mode];
    if(!['trial','paid'].includes(mode)||typeof tool!=='string')fail('route_disabled');
    const me=mode==='trial'?await pay.inspect(asset):await pay.paidAccess(asset,owner);
    if(owner!==me.id)fail('account_changed');
    if(me.reversed||!me.ai)fail('ai_paused');
    if(!checkQuota)return;
    if(mode==='trial'){
      if(!me.sale||!(await pay.catalog()).some(p=>p.buyable))fail('sales_paused');
      if(await marker())fail('already_used');
    }
    const variants=await api().ai.variants(tool);
    const v=variants?.find(x=>x.key==='reference');
    if(!v||!v.available||v.cost!==(mode==='trial'?0:1)||v.free_left!==1)fail('no_allowance');
  }
  async function eligibility(asset,mode='trial'){
    guard();
    if(!['trial','paid'].includes(mode)||!a[mode])fail('route_disabled');
    const me=await pay.inspect(asset),r=read(mode);
    if(mode==='trial'&&r?.used) return {state:'used',canRestore:!!r.job};
    if(r&&!r.used)return {state:r.job?'pending':'unknown',canRestore:!!r.job};
    await check(asset,mode,me.id,true);
    return {state:'available',owner:me.id,canRestore:!!r?.job}
  }
  async function approvedImage(job){
    const asset=job?.outputs?.[0];
    if(job.outputs?.length!==1||asset?.type!=='image'||typeof asset.url!=='string')fail('invalid_output');
    let u;
    try{u=new URL(asset.url,base)}catch{fail('invalid_output')}
    if(u.origin!==base||u.search||u.hash||u.username||u.password||
      !/^\/[a-zA-Z0-9_-]{1,24}\/ai-j[0-9a-f]{18}-0\.(png|jpg|webp)$/.test(u.pathname)||
      !u.pathname.includes('ai-'+job.id+'-0.'))fail('invalid_output');
    const res=await request(u.pathname);
    const mime=res.headers.get('content-type')?.split(';')[0].toLowerCase();
    const max=12*1024*1024;
    if(!res.ok||!['image/jpeg','image/webp','image/png'].includes(mime)||
      !res.body||Number(res.headers.get('content-length')||0)>max)fail('invalid_output');
    const reader=res.body.getReader(),parts=[];
    let length=0;
    for(;;){
      const {value,done}=await reader.read();if(done)break;
      length+=value.length;
      if(length>max){await reader.cancel();fail('invalid_output')}
      parts.push(value);
    }
    if(!length)fail('invalid_output');
    const img=new Blob(parts,{type:mime});
    const h=new Uint8Array(await img.slice(0,12).arrayBuffer());
    const sig=(...bytes)=>bytes.every((b,i)=>h[i]===b);
    if(mime==='image/png'?!sig(137,80,78,71,13,10,26,10):
       mime==='image/jpeg'?!sig(255,216,255):
       !sig(82,73,70,70)||String.fromCharCode(...h.slice(8,12))!=='WEBP')fail('invalid_output');
    return img;
  }
  async function poll(r,input,{signal,onProgress,attempts=38}={}){
    if(!Number.isSafeInteger(attempts)||attempts<1||attempts>80)fail('invalid_poll');
    const s=slot(r.mode),tool=a[r.mode];
    for(let i=0;i<attempts;i++){
      if(signal?.aborted)fail('resume_later');
      if(i)await sleep(i<7?2000:4000);
      if(signal?.aborted)fail('resume_later');
      const {job}=await json('/_ai/job/'+r.job);
      if(!job||job.id!==r.job||job.tool!==tool)fail('invalid_job');
      if(['failed','canceled','blocked'].includes(job.status)){
        if(!r.used)s.write(null);
        fail(job.status==='blocked'?'content_blocked':'generation_failed')
      }
      if(!['queued','running','succeeded'].includes(job.status))fail('invalid_job');
      if(onProgress)onProgress(job.status);
      if(job.status!=='succeeded')continue;
      const image=await approvedImage(job);
      const me=await pay.inspect(input.asset);
      if((r.owner&&me.id!==r.owner)||me.reversed)fail('account_changed');
      if(r.mode==='paid')await pay.paidAccess(input.asset,r.owner);
      if(signal?.aborted)fail('resume_later');
      if(!r.used||r.unsynced){
        r.used=true; r.unsynced=r.mode==='trial';
        s.write(r);
        if(r.unsynced)try{await marker(true);r.unsynced=false;s.write(r)}catch{/* never re-run a completed job */}
      }
      return {image,job:r.job,mode:r.mode,view:r.view};
    }
    fail('resume_later');
  }
  function restore(input,options={}){
    return lock('ai',async()=>{
      guard();const view=await viewOf(input);
      const modes=options.mode?[options.mode]:['paid','trial'];
      for(const mode of modes){
        if(!['trial','paid'].includes(mode)||!a[mode])continue;
        const r=read(mode);
        if(!r?.job||r.view!==view)continue;
        const status=await pay.inspect(input.asset);
        if(r.owner&&r.owner!==status.id)fail('account_changed');
        if(mode==='paid')await pay.paidAccess(input.asset,r.owner);
        return poll(r,input,options)
      }
      fail('no_saved_preview')
    })
  }
  function generate(input,options={}){
    return lock('ai',async()=>{
      const {mode='trial',consent=false,signal,retry=false}=options;
      guard();
      if(!['trial','paid'].includes(mode)||!a[mode])fail('route_disabled');
      if(consent!==true)fail('consent_required');
      const view=await viewOf(input),{asset,framing,image}=input;
      const me=await pay.inspect(asset);
      const prior=read(mode),s=slot(mode);
      if(prior?.used&&mode==='trial')fail('already_used');
      if(prior&&!prior.used){
        if(prior.view!==view||prior.owner!==me.id)fail('other_preview_pending');
        if(prior.job)return poll(prior,input,options);
        if(!retry)fail('preview_unknown');
      }
      if(signal?.aborted)fail('stopped');
      // Explicit replay uses the same owner, input fingerprint and k. GeFeiSites
      // resolves that k before checking quotas. A new request still needs quota.
      if(prior&&!prior.used&&prior.at+30*60000<now())fail('replay_expired');
      // Storage must be writable before any image leaves the page.
      const probe=storage('probe',true);probe.write(true);probe.write(null);
      await check(asset,mode,me.id,!prior||prior.used);
      if(signal?.aborted)fail('stopped');
      const uploaded=await api().ai.upload(image);
      if(!uploaded||!/^[0-9A-Za-z_-]{22}$/.test(uploaded.id)||uploaded.url!=='/_ai/in/'+uploaded.id+'.jpg')fail('invalid_upload');
      await check(asset,mode,me.id,!prior||prior.used);
      const current=read(mode);
      if(current?.k!==prior?.k||current?.used!==prior?.used)fail('other_preview_pending');
      if(signal?.aborted)fail('stopped');
      const r=prior&&!prior.used?prior:{mode,owner:me.id,view,at:now(),job:'',k:crypto.randomUUID().replaceAll('-',''),used:false};
      s.write(r);
      let result;
      try{
        // Same GeFeiSites request as GF.ai.run; keep k across a lost response.
        result=await json('/_ai/run',{tool:a[mode],variant:'reference',k:r.k,
          input:{photo:[uploaded.url],framing}},55000)
      }catch(e){
        if(['free_quota_used','free_network_used','free_region_restricted','variant_unavailable','bad_input','login_required',
            'paused','content_blocked','prompt_blocked','sift_blocked','not_enough_credits','too_many_running'].includes(e.code)){
          s.write(prior?.used?prior:null);throw e
        }
        fail('preview_unknown')
      }
      if(!validJob(result?.job?.id)||result.job.tool!==a[mode])fail('preview_unknown');
      r.job=result.job.id;s.write(r);
      return poll(r,input,options)
    })
  }
  function saved(mode){
    guard();
    if(!['trial','paid'].includes(mode)||!a[mode])return null;
    const r=read(mode);
    return r?{state:r.used?'used':r.job?'pending':'unknown',view:r.view,canRestore:!!r.job}:null
  }
  return Object.freeze({framing:Object.freeze([...a.framing]),eligibility,viewOf,generate,restore,saved})
}
