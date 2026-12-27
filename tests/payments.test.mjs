import test from 'node:test'
import assert from 'node:assert/strict'
import {setup,denied} from './common.mjs'
import {createKit} from '../src/index.mjs'
import tiles from '../examples/tiles.json' with {type:'json'}

test('payment-only example: guest receives two credits, repeat downloads cost one in total',async()=>{
  const {p,ai,asset,paid,db,resume}=await setup(tiles);
  assert.equal(ai,null);
  const {owner,state}=await paid();
  assert.equal(state,'ready');assert.equal(db.credits,1);
  assert.equal((await resume()).state,'idle');
  for(let i=0;i<2;i++)assert.equal(await p.deliver(asset,owner,async()=>'file'),'file');
  assert.equal(db.hits.spends,1);
  assert.ok(!db.paths.some(path=>path.includes('_ai')))
})
test('consent and current quote must match; price change creates no order',async()=>{
  const {db,p,asset,selection}=await setup(),offer=(await p.catalog())[0];
  const action=confirmed=>p.checkout(asset,offer,{selection,accountId:'',confirmed});
  await denied(action(false),'confirm_checkout');
  db.products[0].price+=100;
  await denied(action(true),'price_changed');
  db.products[0].providers=['other'];await denied(action(true),'not_buyable');
  assert.equal(db.hits.orders,0);
})
test('checks credits, sales pause, first-purchase bonus and duplicate keys',async()=>{
  const {db,p,checkout}=await setup();
  db.paused=true;await denied(checkout(),'sales_paused');
  db.paused=false;db.products[0].credits++;
  await denied(p.catalog(),'catalog_mismatch');db.products[0].credits--;
  db.products[0].first_bonus=1;await denied(p.catalog(),'catalog_mismatch');
  db.products[0].first_bonus=0;db.products.push(db.products[0]);
  await denied(p.catalog(),'catalog_mismatch');
})
test('pending, changed quote in ledger and stale selection cannot unlock',async()=>{
  const {p,checkout,asset,settle,resume,db}=await setup();
  await checkout();assert.equal((await resume()).state,'pending');
  await denied(checkout(),'pending_order');settle();
  assert.equal((await p.resume(asset,'d'.repeat(64))).state,'reselect');
  for(const [field,value] of Object.entries({amount:777,currency:'eur',credits:4,provider:'elsewhere',product:'other',kind:'subscription'})){
    const old=db.ledger[0][field];db.ledger[0][field]=value;
    assert.equal((await resume()).state,'pending');db.ledger[0][field]=old
  }
  assert.equal(db.hits.spends,0);
  assert.equal((await resume()).state,'ready');
})
test('reopening a browser adapter restores only a verified order and spends once',async()=>{
  const {checkout,platform,asset,selection,client,settle,db}=await setup();
  await checkout();settle();const p=createKit(client,platform).payments;
  const out=await Promise.allSettled([p.resume(asset,selection),p.resume(asset,selection)]);
  assert.equal(out.filter(x=>x.status==='fulfilled')[0].value.state,'ready');
  assert.equal(out.filter(x=>x.status==='rejected')[0].reason.code,'busy');
  assert.equal(db.hits.spends,1)
})
test('lost checkout response and ambiguous matches never auto-spend',async()=>{
  const {gf,checkout,p,settle,resume,db,asset}=await setup();
  const buy=gf.pay.buy;gf.pay.buy=async(...a)=>{await buy(...a);throw Error('disconnect')};
  await denied(checkout(),'payment_unknown');settle();
  assert.equal((await resume()).state,'review');
  db.ledger.push({...db.ledger[0],id:'o9999'});
  assert.equal((await resume()).state,'ambiguous');assert.equal(db.hits.spends,0);
  await denied(p.forgetPending(),'confirm_forget');await p.forgetPending(true);
  await denied(p.redeem(asset,{accountId:db.account}),'confirm_redeem');
  await p.redeem(asset,{accountId:db.account,confirmed:true});assert.equal(db.hits.spends,1)
})
test('orders older than a day need manual review even with id',async()=>{
  const {db,checkout,settle,resume}=await setup();await checkout();settle();db.now+=86400001;
  assert.equal((await resume()).state,'review');assert.equal(db.hits.spends,0)
})
test('delayed confirmation looks up Waffo status once per minute',async()=>{
  const {db,gf,checkout,settle,resume}=await setup();let calls=0;
  gf.pay.status=async order=>{calls++;if(calls===2)settle();return {order,status:db.ledger[0].status}};
  await checkout();await resume();assert.equal(calls,0);
  db.now+=61000;await resume();await resume();assert.equal(calls,1);
  db.now+=61000;assert.equal((await resume()).state,'ready');assert.equal(calls,2)
})
test('pending reminder is not an order cancellation; canceled orders release it',async()=>{
  const {p,checkout,settle,resume,db}=await setup();await checkout();
  const r=p.pending();await p.forgetPending(true);
  await denied(checkout(),'pending_order');assert.equal(db.hits.orders,1);assert.ok(r.id);
  settle('canceled');await checkout();settle('canceled');
  assert.equal((await resume()).state,'canceled');assert.equal(p.pending(),null)
})
test('partial refund before unlock and negative adjustments block spending',async()=>{
  const {db,p,checkout,settle,resume}=await setup();await checkout();settle();
  db.ledger[0].refunded=1;assert.equal((await resume()).state,'refunded');
  assert.equal(p.pending(),null);assert.equal(db.hits.spends,0);
  db.debt=1;await denied(checkout(),'refund_adjustment')
})
test('balance is used explicitly instead of selling another pack',async()=>{
  const {db,kit,p,paid,selection}=await setup();const {owner}=await paid(1),key=await kit.keyFor('B');
  await denied(p.checkout(key,(await p.catalog())[0],{confirmed:true,selection,accountId:owner}),'use_balance');
  await p.redeem(key,{confirmed:true,accountId:owner});await p.redeem(key,{confirmed:true,accountId:owner});
  assert.equal(db.credits,2);assert.equal(db.hits.orders,1)
})
test('no entitlement, no build; account change or revoked access while building blocks delivery',async()=>{
  const {db,p,asset,paid}=await setup();
  let built=0;
  await denied(p.deliver(asset,'fake',async()=>built++),'account_changed');assert.equal(built,0);
  const {owner}=await paid();
  await denied(p.deliver(asset,owner,async()=>{db.account='other'}),'account_changed');
  db.account=owner;
  await denied(p.deliver(asset,owner,async()=>{delete db.rights[asset]}),'locked')
})
test('a logged-in order cannot be redeemed by a different account',async()=>{
  const {db,checkout,settle,resume}=await setup();db.account='one';await checkout();settle();
  db.account='two';await denied(resume(),'account_changed');assert.equal(db.hits.spends,0)
})
test('spend response dropped: access is rechecked without a second debit',async()=>{
  const {db,gf,paid}=await setup(),real=gf.credits.spend;
  gf.credits.spend=async(...args)=>{await real(...args);throw Error('lost')};
  assert.equal((await paid()).state,'ready');assert.equal(db.hits.spends,1)
})
test('storage blocked, duplicate clicks, or an unavailable order service cannot create another sale',async()=>{
  const {db,gf,checkout,platform}=await setup();
  const store=platform.local;platform.local={getItem:()=>null,setItem:()=>{throw Error()}};
  await denied(checkout(),'storage_unavailable');assert.equal(db.hits.orders,0);platform.local=store;
  db.account='known';gf.orders=async()=>null;
  await denied(checkout(),'orders_unavailable');gf.orders=async()=>[];
  const out=await Promise.allSettled([checkout(),checkout()]);
  assert.equal(out.filter(r=>r.status==='rejected').length,1);
  assert.equal(db.hits.orders,1)
})
