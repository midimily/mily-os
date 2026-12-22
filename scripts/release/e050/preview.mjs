// A standalone, offline preview. Keep the demo transport out of the release build.
import {writeFileSync} from 'node:fs';
import {root} from '../../lib/foundation.mjs';

export async function preview(build,html,css,path){
  const demo=await build({absWorkingDir:root,write:false,bundle:true,format:'esm',target:'es2022',
    stdin:{resolveDir:root,contents:`
      import {fixture} from './scripts/release/e050/fixtures.mjs';
      const prefix='/monitor/api/';
      globalThis.fetch=async(path,options)=>{
        if(options?.method!=='GET'||!path.startsWith(prefix))throw Error('preview_read_only');
        return Response.json(fixture(path.slice(prefix.length)));
      };
      for(const form of document.forms)form.inert=true;
      import('./p0/alpha/app.js');
    `},
    plugins:[{name:'no-login',setup(b){
      b.onResolve({filter:/^p0-password$/},()=>({path:'disabled',namespace:'preview'}));
      b.onLoad({filter:/.*/,namespace:'preview'},()=>({contents:"export function hashPassword(){throw Error('preview_read_only')}"}));
    }}]});
  const code=demo.outputFiles[0].text.replaceAll('</script','<\\/script');
  const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'";
  writeFileSync(path,html.replace('<meta charset="utf-8">',s=>s+'<meta http-equiv="Content-Security-Policy" content="'+csp+'">')
    .replace('<link rel="stylesheet" href="/style.css">',()=>'<style>'+css+
      '#account{display:none!important}.demo-label{font-size:12px;color:#87520b;background:#fff0cd;border-radius:6px;padding:4px 6px}</style>')
    .replace('<details id="account" hidden>','<span class="demo-label">模拟数据</span><details id="account" hidden inert>')
    .replace('<script type="module" src="/app.js"></script>',()=>'<script type="module">'+code+'</script>'));
}
