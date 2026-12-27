import {createRuntime} from './runtime.mjs'
import {createPayments} from './payments.mjs'
import {createPreview} from './preview.mjs'
import {mountPanel} from './panel.mjs'

export function createKit(spec, platform={}) {
  const rt=createRuntime(spec,platform);
  const payments=createPayments(rt);
  const ai=createPreview(rt,payments);
  // One asset is the unit of sale. A selection records which version was
  // confirmed at checkout. Users can export another version of an owned asset.
  async function prepare(source,version='local'){
    const asset=await rt.keyFor(source);
    if(typeof version!=='string'||!version||version.length>4096)rt.fail('invalid_selection');
    return {asset,selection:await rt.hash(JSON.stringify([asset,version]))}
  }
  // The compact adapter takes snapshots of the app state, leaving all photo
  // encoding and file formats in the host tool. Source bytes define ownership.
  function connect(root,app){
    if(typeof app?.current!=='function'||typeof app.build!=='function'||
       (ai&&typeof app.preview!=='function'))rt.fail('missing_adapter');
    async function read(){
      const item=await app.current();
      if(!item)return null;
      const {source,image,framing,version='local',activePreview}=item;
      if(typeof version!=='string'||!version||version.length>4096)rt.fail('invalid_selection');
      const asset=await rt.keyFor(source);
      const selection=await rt.hash(JSON.stringify([asset,version,framing??null,
        image?await rt.hash(image):null,activePreview??null]));
      return {asset,selection,image,framing,activePreview,item}
    }
    return mount(root,{lang:app.lang,save:app.save,onState:app.onState,read,
      preview:(result,v)=>app.preview(result,v.item),build:v=>app.build(v.item)})
  }
  function mount(root,options){
    return mountPanel(root,options,{rt,payments,ai})
  }
  return Object.freeze({payments,ai,prepare,keyFor:rt.keyFor,hash:rt.hash,mount,connect})
}
