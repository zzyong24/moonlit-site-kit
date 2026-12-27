#!/usr/bin/env node
import {readFile, mkdir,writeFile} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import {buildFiles} from '../src/bundle.mjs'
async function read(file){
  const raw=await readFile(file,'utf8');
  try{return JSON.parse(raw)}catch{throw new Error('Invalid JSON. No contents printed.')}
}
async function main(){
  const [src,target,current,...rest]=process.argv.slice(2);
  if(!target||rest.length)throw new Error('Use: node bin/build.mjs site.json new-folder [current-settings.json]');
  const files=await buildFiles(await read(src),current?await read(current):undefined);
  const dir=resolve(target);
  await mkdir(dirname(dir),{recursive:true});
  await mkdir(dir); // A build always goes to a new version; never update a rollout in place.
  for(const [name,data] of Object.entries(files))await writeFile(resolve(dir,name),data,{flag:'wx'});
  console.log('Created '+Object.keys(files).join(', ')+'. No deployment performed.');
}
main().catch(e=>{
  console.error(e.code==='EEXIST'?'Choose a new output directory. No previous build overwritten.':e.message);
  process.exitCode=1;
})
