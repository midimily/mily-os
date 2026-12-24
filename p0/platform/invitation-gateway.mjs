// Public browser entry only. The route marker selects a verifier and never grants access.
// No collector, bearer, host override, arbitrary URL, or platform session reaches the other instance.
import {request} from 'node:https';
import {COOKIE,browserRequest,setCookie} from '../browser/policy.mjs';
import {AccessError,demand} from '../identity/policy.mjs';

const betaOrigin='https://localhost:18447';
const prefix=COOKIE+'=b.';
const endpoint=/^\/monitor\/api\/(?:session|businesses|password|logout|logout-all|agent\.zip|intake(?:\/[a-z][a-z0-9_-]{0,63}\/(?:test|staging)\/(?:invite|withdraw|renew|cancel-renewal|revoke-host|revoke-direct|pause|resume))?|businesses\/[a-z][a-z0-9_-]{0,63}\/(?:test|staging)\/[a-zA-Z0-9_][a-zA-Z0-9._-]{0,99}(?:\/[a-zA-Z0-9_][a-zA-Z0-9._-]{0,99}){0,3})$/;
export function betaAccount(name){
  return ['manager','developer','reviewer'].includes(name);
}
function upstream(ca,path,method,headers,body){
  return new Promise((resolve,reject)=>{
    const call=request({hostname:'127.0.0.1',port:18447,servername:'localhost',ca,agent:false,
      method,path,headers,signal:AbortSignal.timeout(5000)},async reply=>{
      try{
        const parts=[];
        let total=0;
        for await(const chunk of reply){
          total+=chunk.length;
          if(total>2097152)throw Error();
          parts.push(chunk);
        }
        resolve({status:reply.statusCode,headers:reply.headers,bytes:Buffer.concat(parts)});
      }catch{reply.destroy();reject(Error());}
    });
    call.once('error',reject);
    call.end(body);
  });
}
export function invitationGateway(origin,ca,send=upstream){
  let active=0;
  async function relay(req,res,token,loginBody){
    const h=req.headers,post=req.method==='POST';
    demand(post||req.method==='GET',405,'invalid_request');
    demand(!h.authorization&&!h['transfer-encoding']&&!h['content-encoding']&&
      (req.headersDistinct.cookie?.length??0)<=1,400,'invalid_request');
    browserRequest(post?{method:'POST',headers:{...h,'content-length':'0'}}:req,origin);
    if(!loginBody)demand(req.url.length<=384&&endpoint.test(req.url)&&!req.url.includes('//'),404,'feature_unavailable');
    const length=Number(h['content-length']??0);
    demand(Number.isSafeInteger(length)&&length>=0&&length<=12288&&(!length||post&&h['content-type']==='application/json'),400,'invalid_request');
    demand(active<8,429,'beta_busy');
    active++;
    try{
      const headers={host:'localhost:18447','x-mily-request':'monitor','sec-fetch-site':'same-origin'};
      if(token)headers.cookie=COOKIE+'='+token;
      if(post)headers.origin=betaOrigin;
      for(const key of ['x-mily-session-ref','x-mily-logout-id']){
        if(h[key])headers[key]=h[key];
      }
      let bytes=loginBody;
      if(!bytes){
        const chunks=[];
        let size=0;
        for await(const chunk of req){
          size+=chunk.length;
          demand(size<=length,400,'invalid_request');
          chunks.push(chunk);
        }
        demand(size===length,400,'invalid_request');
        bytes=Buffer.concat(chunks);
      }
      if(bytes.length){
        headers['content-type']='application/json';
        headers['content-length']=String(bytes.length);
      }
      const reply=await send(ca,req.url,req.method,headers,bytes);
      const cookies=reply.headers['set-cookie']??[];
      if(cookies.length){
        const match=/^__Host-mily_monitor=([A-Za-z0-9_-]{43}|); Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=(\d{1,10})$/.exec(cookies[0]);
        demand(cookies.length===1&&match&&(!match[1]||loginBody&&reply.status===200),503,'unexpected_session');
        res.setHeader('Set-Cookie',setCookie(match[1]?'b.'+match[1]:'',Number(match[2])));
      }else if(reply.status===401&&req.url==='/monitor/api/session')res.setHeader('Set-Cookie',setCookie('',0));
      if(loginBody&&reply.status===200)demand(cookies.length===1,503,'missing_session');
      const type=reply.headers['content-type']?.split(';')[0];
      res.writeHead(reply.status,{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Content-Type':['application/zip','application/octet-stream'].includes(type)?type:'application/json'});
      res.end(reply.bytes);
    }finally{active--;}
  }
  return {
    login(req,res,data){
      demand(req.url==='/monitor/api/login'&&req.method==='POST'&&betaAccount(data.username),403,'wrong_realm');
      return relay(req,res,null,Buffer.from(JSON.stringify(data)));
    },
    wrap(next){
      return (req,res)=>{
        if(!req.url.startsWith('/monitor/api/'))return next(req,res);
        const cookies=(req.headers.cookie??'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(COOKIE+'='));
        if(!cookies.some(v=>v.startsWith(prefix)))return next(req,res);
        const refuse=status=>{
          if(res.headersSent){res.destroy();return;}
          res.writeHead(status,{'Cache-Control':'no-store',Connection:'close','Content-Type':'application/json'});
          res.end('{"error":"beta_request_failed"}');
        };
        const token=cookies[0].slice(prefix.length);
        if(cookies.length!==1||!/^[A-Za-z0-9_-]{43}$/.test(token))return refuse(400);
        if(req.url==='/monitor/api/login')return refuse(409);
        return relay(req,res,token).catch(e=>refuse(e instanceof AccessError?e.status:503));
      };
    }
  };
}
