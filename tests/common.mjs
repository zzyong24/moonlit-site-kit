import assert from 'node:assert/strict'
import {createKit} from '../src/index.mjs'
import {compile} from '../src/config.mjs'
import {fixture,demoJpeg} from '../demo/fixture.mjs'
import paint from '../examples/paint.json' with {type:'json'}
export async function setup(example=paint){
  const f=fixture(example);
  const client=compile(example).client;
  const kit=createKit(client,f.platform),p=kit.payments;
  const input={...await kit.prepare('asset-A','crop-A'),image:demoJpeg(),framing:client.ai?.framing[0]};
  const {asset,selection}=input;
  const checkout=async(index=0)=>p.checkout(asset,(await p.catalog())[index],
    {confirmed:true,selection,accountId:(await p.account()).id});
  const resume=()=>p.resume(asset,selection);
  const paid=async(index=0)=>{await checkout(index);f.settle();return resume()};
  return {...f,kit,p,ai:kit.ai,client,input,asset,selection,checkout,resume,paid}
}
export const denied=(promise,code)=>assert.rejects(promise,e=>e.code===code);
