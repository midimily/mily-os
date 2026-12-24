import {watchIntake} from './intake-panel.js';
document.getElementById('intake').mount=watchIntake;
import {watchDeveloper} from './developer-panel.js';
document.getElementById('developer').mount=watchDeveloper;
await import('../alpha/app.js');

const welcome=document.getElementById('welcome');
if(welcome)for(const button of document.querySelectorAll('[data-agent]')){
  button.onclick=async()=>{
    const label=button.textContent;
    button.disabled=true;
    try{
      const response=await fetch('/monitor/api/agent.zip',{headers:{'X-Mily-Request':'monitor'},
        credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw Error();
      const data=await response.arrayBuffer();
      const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),v=>v.toString(16).padStart(2,'0')).join('');
      if(sha!==welcome.dataset.digest)throw Error();
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([data],{type:'application/zip'}));
      link.download='mily-os-agent-'+welcome.dataset.version+'-'+sha.slice(0,12)+'.zip';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    }catch{
      button.textContent='下载失败，请刷新重试';
      setTimeout(()=>{button.textContent=label;},5000);
    }finally{button.disabled=false;}
  };
}
