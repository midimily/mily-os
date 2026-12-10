import {open,statfs} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
/** Fixed Linux interfaces only. Failed reads remain null; no shell, service control, DB or remote configuration. */
async function bounded(path){const file=await open(path,'r');try{const buffer=Buffer.alloc(65537);const {bytesRead}=await file.read(buffer,0,buffer.length,0);if(bytesRead>65536)throw new Error('Source too large');return buffer.subarray(0,bytesRead).toString()}finally{await file.close()}}
export function cpuCounters(text){const fields=text.split('\n')[0].trim().split(/\s+/);if(fields.shift()!=='cpu'||fields.length<8)throw new Error('CPU source invalid');const values=fields.slice(0,8).map(Number);if(values.some(v=>!Number.isSafeInteger(v)||v<0))throw new Error('CPU counters invalid');const total=values.reduce((a,b)=>a+b,0);if(!Number.isSafeInteger(total))throw new Error('CPU overflow');return{total,idle:values[3]+values[4]}}
export function cpuRatio(before,after){const total=after.total-before.total,idle=after.idle-before.idle;if(total<=0||idle<0||idle>total)return null;return(total-idle)/total}
export function memoryRatio(text){const values={};for(const line of text.split('\n')){const m=/^(MemTotal|MemAvailable):\s+(\d+) kB$/.exec(line);if(m)values[m[1]]=Number(m[2])}if(!Number.isSafeInteger(values.MemTotal)||!Number.isSafeInteger(values.MemAvailable)||values.MemTotal<=0||values.MemAvailable<0||values.MemAvailable>values.MemTotal)return null;return 1-values.MemAvailable/values.MemTotal}
export function usedRatio(total,free){if(total<=0n||free<0n||free>total)return null;return Number((total-free)*1000000n/total)/1000000}
export function uptimeSeconds(text){if(!/^\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s*$/.test(text))return null;const value=Number(text.trim().split(/\s+/)[0]);return Number.isFinite(value)&&value>=0&&value<=Number.MAX_SAFE_INTEGER?value:null}
export async function sampleHost(){
 if(process.platform!=='linux')throw new Error('Linux collector required; unsupported platforms produce no observations');
 const values={cpu:null,memory:null,disk:null,inode:null,uptime:null};
 const measured=await Promise.allSettled([
  (async()=>{const a=cpuCounters(await bounded('/proc/stat'));await delay(200);return cpuRatio(a,cpuCounters(await bounded('/proc/stat')))})(),
  bounded('/proc/meminfo').then(memoryRatio),statfs('/',{bigint:true}),
  bounded('/proc/uptime').then(uptimeSeconds)
 ]);
 if(measured[0].status==='fulfilled')values.cpu=measured[0].value;
 if(measured[1].status==='fulfilled')values.memory=measured[1].value;
 if(measured[2].status==='fulfilled'){const s=measured[2].value;values.disk=usedRatio(s.blocks,s.bavail);values.inode=usedRatio(s.files,s.ffree)}
 if(measured[3].status==='fulfilled')values.uptime=measured[3].value;
 return{observed_at:Date.now(),values};
}
