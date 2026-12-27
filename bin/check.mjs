#!/usr/bin/env node
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {buildFiles} from '../src/bundle.mjs'
const [source,folder,settings]=process.argv.slice(2);
async function check(){
  if(!source||!folder)throw new Error('Use: node bin/check.mjs site.json built-folder [current-settings.json]');
  const parse=async file=>{const text=await readFile(file,'utf8');try{return JSON.parse(text)}catch{throw new Error('Invalid JSON')}};
  const files=await buildFiles(await parse(source),settings?await parse(settings):undefined);
  for(const [key,data] of Object.entries(files)){
    if(await readFile(resolve(folder,key),'utf8')!==data)throw new Error('Mismatch: '+key);
  }
  console.log('Verified '+Object.keys(files).length+' build files.');
}
check().catch(e=>{console.error(e.message);process.exitCode=1})
