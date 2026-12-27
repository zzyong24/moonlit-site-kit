import {compile} from '../src/config.mjs'
import {createKit} from '../src/index.mjs'
import {fixture} from './fixture.mjs'
const get=id=>document.getElementById(id);
const opt=new URLSearchParams(location.search),onlyPay=opt.get('site')==='tiles',english=opt.get('lang')==='en';
const name=onlyPay?'tiles':'paint';
if(location.hostname!=='127.0.0.1')throw new Error('Local demo only');
get(onlyPay?'simple':english?'english':'full').setAttribute('aria-current','page');
const config=await (await fetch('/examples/'+name+'.json')).json();
const {client}=compile(config);
const {db,settle,platform}=fixture(config,location.origin);
const kit=createKit(client,platform);
let index=0,active=null,input=null;
const swatches=[
  ['#1e514d','#53877b','#f4d89a','#ee9c68','#9a4534'],
  ['#40304e','#85546d','#cd9086','#facbbb','#f3e6ab']
];
const enhanced=[
  ['#123a39','#3f776c','#ffe7ac','#f28650','#943b29'],
  ['#301e41','#82415e','#cc706f','#ffb099','#f8e79d']
];
function draw(colors){
  const canvas=document.createElement('canvas');canvas.width=640;canvas.height=400;
  const ctx=canvas.getContext('2d');
  colors.forEach((hex,i)=>{
    ctx.fillStyle=hex;ctx.fillRect(i*128,0,128,400);
    ctx.fillStyle=i>=2&&i<=3||i===4&&index===1?'#152f32':'#fff';
    ctx.font='500 21px monospace';ctx.fillText(hex.toUpperCase(),i*128+17,365);
  });
  return canvas
}
const encode=(canvas,type)=>new Promise(resolve=>canvas.toBlob(resolve,type,.96));
async function select(){
  active=null;
  const image=await encode(draw(swatches[index]),'image/jpeg');
  db.output=await encode(draw(enhanced[index]),'image/png');
  input={image,framing:client.ai?.framing[0]};
  get('download').hidden=true;render()
}
function render(){
  const canvas=get('sample');
  canvas.getContext('2d').drawImage(draw((active?enhanced:swatches)[index]),0,0);
  get('caption').textContent=(active?'增强预览（模拟）':'本地色样')+' · '+(index?'晚霞':'森林');
  get('local').hidden=!active;
  get('hint').textContent=onlyPay?'每次解锁一个色样，同一色样可重复下载。':
    '可直接购买本地版，也可先试一次模拟增强。两个版本共用一次解锁。';
}
function summary(){
  const h=db.hits;
  get('counters').textContent='模拟增强 '+h.runs+' 次 · 订单 '+h.orders+' 笔 · 已兑换 '+h.spends+' 次 · 余额 '+db.credits+' 次';
  get('cashier').hidden=db.ledger[0]?.status!=='pending'
}
await select();
const app=kit.connect(get('widget'),{
  lang:english?'en':'zh',onState:summary,
  current(){return {...input,source:input.image,version:active?.job||'local',activePreview:active?.mode}},
  async preview(result){active=result;render()},
  async build(){
    const body=(active?enhanced:swatches)[index].join('\n')+'\n';
    return {blob:new Blob([body],{type:'text/plain'}),name:'palette-'+(index+1)+'.txt'}
  },
  async save({blob,name}){
    const receipt=get('download');
    receipt.hidden=false;
    receipt.textContent='模拟交付完成 · '+name+' · '+blob.size+' B · '+(await blob.text()).trim().replaceAll('\n',' ')
  }
});
await app.ready;summary();
get('swap').onclick=async()=>{await selectNext()};
async function selectNext(){index=1-index;await select();await app.refresh()}
get('local').onclick=async()=>{active=null;render();await app.refresh()};
get('complete').onclick=()=>{settle();summary()};
get('cancel').onclick=()=>{settle('canceled');summary()};
get('reset').href=location.href;
