// Framework-free UI. read() returns the current view, never cached user bytes.
// App hooks supply only site-specific preview and file creation.
export function mountPanel(root,options,{rt,payments:pay,ai}){
  const {read,build,preview,save,lang='en',onState}=options||{};
  if(!root?.ownerDocument||typeof read!=='function'||typeof build!=='function'||
     (ai&&typeof preview!=='function'))rt.fail('missing_adapter');
  const doc=root.ownerDocument;
  const t=(en,zh)=>/^zh/i.test(lang)?zh:en;
  const elem=(tag,txt='',cls='')=>{
    const el=doc.createElement(tag);if(cls)el.className=cls;
    el.textContent=txt;return el;
  };
  const panel=elem('section','','gfka'),status=elem('p','','gfka-message'),body=elem('div','','gfka-actions');
  const working=t('Checking…','核对中…'),refreshText=t('Check again','重新核对');
  status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  panel.setAttribute('aria-label',t('Preview and download','预览与下载'));
  panel.append(status,body);root.replaceChildren(panel);
  let busy=false,disposed=false,queued=false,abort;
  const message={
    reselect:t('Reopen the exact version you chose before checkout. No credit used.','请重新选择付款前的同一版本。未扣下载次数。'),
    review:t('Payment found. Check your balance, then use a credit manually.','已查到付款，请核对余额，清除本机待核对记录后手动兑换。'),
    pending:t('Awaiting confirmation. Check the order before buying again.','等待支付结果，请先核对订单，避免重复购买。'),
    ambiguous:t('Multiple orders found. Check your order history before continuing.','有多笔相符的订单，请先核对订单记录。'),
    reversed:t('Check your refund balance before continuing.','请先核对退款后的余额。'),
    canceled:t('Checkout was canceled.','订单已取消。'),refunded:t('This order was refunded.','该订单已退款。'),
    account_changed:t('Account changed. Return to the original account.','账号已切换，请回到原账号。'),
    price_changed:t('The price changed. Review the updated price.','售价有变化，请核对新价格。'),
    storage_unavailable:t('Enable site storage and try again.','请允许本站存储后重试。'),
    pending_order:t('Check your earlier order before buying again.','请先核对上一笔订单。'),
    no_saved_preview:t('Select the original input and framing.','请重新选择同一张图片和取景。'),
    consent_required:t('Consent is needed before uploading.','请先确认是否同意上传选区。'),
    resume_later:t('Your preview can be checked again without a new job.','稍后可继续查询，无需重新生成。'),
    preview_unknown:t('Response lost. Retry only this selection.','响应中断，只能用原选区重试。'),
    ready:t('Your file is unlocked.','文件已解锁。'),
    payment_unknown:t('The order may exist. Check your receipt before retrying.','订单可能已创建，请先核对结果。'),
    no_allowance:t('Preview allowance used.','当前预览额度已用完。'),
    already_used:t('Free preview already used.','免费预览已用过。'),
    content_blocked:t('This image cannot be processed.','这张图片无法处理。'),
    generation_failed:t('No approved result. You can keep working locally.','未得到可用结果，可以继续本地制作。'),
    wrong_site_or_preview:t('Checkout and AI are disabled in preview or on another domain.','预览或域名不匹配，已禁用支付与 AI。'),
    view_changed:t('Selection changed. Check the current version first.','选区已变，请核对当前版本。'),
    sent:t('File prepared.','文件已准备好。'),shown:t('Preview ready.','预览已就绪。'),
    generic:t('Could not verify. Please check again.','暂时无法核实，请重新核对。')
  };
  const label=code=>Object.hasOwn(message,code)?message[code]:message.generic;
  function state(code,txt){
    if(disposed)return;
    status.textContent=txt;
    panel.dataset.state=code;
    if(typeof onState==='function')try{onState(code)}catch{/* observers never control the order */}
  }
  function tip(txt){body.append(elem('p',txt,'gfka-note'))}
  function button(id,txt,handler,sub=false){
    const el=elem('button',txt,sub?'gfka-secondary':'gfka-primary');
    el.type='button';el.dataset.action=id;
    el.addEventListener('click',()=>run(handler));
    body.append(el);return el;
  }
  function consent(text){
    const row=elem('label','','gfka-check'),check=elem('input');
    check.type='checkbox';row.append(check,elem('span',text));body.append(row);
    return check;
  }
  function requireCheck(check,el){
    el.disabled=true;
    check.addEventListener('change',()=>{if(!busy)el.disabled=!check.checked})
  }
  async function unchanged(input){
    const next=await read();
    if(disposed||!next||next.asset!==input.asset||next.selection!==input.selection)
      rt.fail('view_changed');
    return next
  }
  async function file(input,owner){
    const result=await pay.deliver(input.asset,owner,async()=>build(await unchanged(input)));
    await unchanged(input);
    if(!result?.blob?.size||!(result.blob instanceof Blob)||typeof result.name!=='string'||
      !result.name.trim()||/[/\\\u0000-\u001f]/.test(result.name))rt.fail('bad_file');
    if(save)await save(result);
    else{
      const url=URL.createObjectURL(result.blob),anchor=elem('a');
      anchor.download=result.name;anchor.href=url;anchor.hidden=true;panel.append(anchor);
      try{anchor.click()}finally{anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),60000)}
    }
    return 'sent'
  }
  async function aiActions(input,me,restoreOnly=false){
    if(!ai||!input.image)return;
    const view=await ai.viewOf(input);
    const mode=me.owns&&rt.cfg.ai.paid?'paid':'trial';
    async function act(kind,restore,check,retry=false){
      const next=await unchanged(input);
      if(view!==await ai.viewOf(next))rt.fail('view_changed');
      const opt={mode:kind,signal:abort.signal,consent:!!check?.checked,retry};
      state('processing',t('Preparing your preview…','正在准备预览…'));
      const result=restore?await ai.restore(next,opt):await ai.generate(next,opt);
      const current=await unchanged(next);
      if(view!==await ai.viewOf(current))rt.fail('view_changed');
      await preview(result,current);return 'shown';
    }
    for(const kind of ['paid','trial']){
      const rec=ai.saved(kind);
      if(rec?.canRestore&&rec.view===view&&rec.state!=='unknown'&&input.activePreview!==kind){
        button('restore-'+kind,(kind==='trial'?t('Reopen free preview','查看免费预览'):t('Reopen member preview','查看已购预览')),
          ()=>act(kind,true),true);
      }
    }
    if(restoreOnly||!rt.cfg.ai[mode])return;
    const eligibility=await ai.eligibility(input.asset,mode);
    if(eligibility.state==='used'){if(!input.activePreview)tip(message.already_used);return}
    if(eligibility.state==='pending'){
      if(ai.saved(mode)?.view!==view)tip(message.no_saved_preview);
      return
    }
    const retry=eligibility.state==='unknown';
    if(retry&&ai.saved(mode)?.view!==view){tip(message.no_saved_preview);return}
    const check=consent(t('Send this selection to Kie.ai for AI processing and safety checks.','同意将当前选区交给 Kie.ai 增强并进行内容审核。'));
    const name=retry?t('Retry this preview','重试原预览'):
      mode==='trial'?t('Free AI preview · once','免费 AI 预览一次'):t('Use member AI preview','使用已购 AI 预览');
    requireCheck(check,button('preview-'+mode,name,()=>act(mode,false,check,retry),true));
  }
  async function draw(notice=''){
    body.replaceChildren();
    const pending=pay.pending(),input=await read();
    rt.guard();
    if(!input){
      state('empty',pending?message.reselect:t('Choose a file to begin.','请选择文件。'));
      button('refresh',refreshText,null,true);return
    }
    rt.validKey(input.asset);
    if(!/^[a-f0-9]{64}$/.test(input.selection))rt.fail('invalid_selection');
    const me=await pay.inspect(input.asset);
    if(disposed)return;
    if(me.reversed){state('reversed',message.reversed);button('refresh',refreshText,null,true);return}
    if(pending){
      const match=pending.asset===input.asset&&pending.selection===input.selection;
      state('pending',notice&&notice!=='shown'?label(notice):match?message.pending:message.reselect);
      if(!match&&pending.asset===input.asset)try{await aiActions(input,me,true)}catch{tip(message.no_saved_preview)}
      if(match)button('verify',t('Check payment','核对付款结果'),async()=>{
        const v=await unchanged(input);
        return (await pay.resume(v.asset,v.selection)).state
      });
      const check=consent(t('I checked my orders. Clear the local reminder only.','我已核对订单，只清除本机提醒，保留平台订单。'));
      requireCheck(check,button('forget',t('Clear reminder','清除提醒'),async()=>{
        if(!check.checked)rt.fail('confirm_forget');
        await pay.forgetPending(true)
      },true));
      return
    }
    const defaultMsg=me.owns?message.ready:me.credits>0?
      t('Downloads left: ','剩余下载次数 ')+me.credits:t('One credit unlocks this file.','使用 1 次下载额度解锁当前文件。');
    state(me.owns?'unlocked':me.credits?'balance':'locked',notice?label(notice):defaultMsg);
    try{await aiActions(input,me)}catch(e){
      tip(Object.hasOwn(message,e?.code)?label(e.code):t('AI unavailable. Local tools still work.','AI 暂不可用，可继续本地制作。'))
    }
    if(me.owns){
      button('download',t('Download file','下载文件'),()=>file(input,me.id));
    }else if(me.credits>0){
      button('redeem',t('Unlock with 1 credit','使用 1 次额度解锁'),async()=>{
        await unchanged(input);return (await pay.redeem(input.asset,{confirmed:true,accountId:me.id})).state
      });
    }else{
      const offers=me.sale?(await pay.catalog()).filter(o=>o.buyable):[];
      if(!offers.length)tip(t('Checkout is unavailable.','暂时无法购买。'));
      for(const o of offers)button('buy-'+o.key,
        t('Buy ','购买 ')+o.credits+t(o.credits===1?' credit':' credits',' 次下载')+' · '+o.priceText,
        async()=>{
          const v=await unchanged(input);
          return (await pay.checkout(v.asset,o,{confirmed:true,accountId:me.id,selection:v.selection})).state
        });
    }
    button('refresh',refreshText,null,true);
  }
  async function run(fn){
    if(disposed)return;
    if(busy){if(!fn)queued=true;return}
    busy=true;abort=new AbortController();panel.setAttribute('aria-busy','true');
    for(const el of body.querySelectorAll('input,button'))el.disabled=true;
    state('checking',working);
    let notice='';
    try{
      if(fn)try{notice=await fn()}catch(e){notice=e?.code||'generic'}
      if(!disposed)await draw(notice);
    }catch(e){
      if(!disposed){body.replaceChildren();state('unavailable',label(e?.code));button('refresh',refreshText,null,true)}
    }finally{
      busy=false;panel.removeAttribute('aria-busy');
      if(queued){queued=false;void run()}
    }
  }
  function destroy(){disposed=true;abort?.abort();panel.remove()}
  return Object.freeze({refresh:()=>run(),ready:run(),destroy})
}
