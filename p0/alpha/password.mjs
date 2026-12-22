import {randomUUID} from 'node:crypto';
import {AccessError,demand} from '../identity/policy.mjs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';

const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
export function authBody(buffer,change){
  let body;
  try{body=parseJson(buffer);}catch{throw new AccessError(400,'invalid_request');}
  demand(body&&!Array.isArray(body)&&Object.keys(body).sort().join()===
    (change?'newPasswordHash,passwordHash':'passwordHash,username')&&hash(body.passwordHash),400,'invalid_request');
  if(change)demand(hash(body.newPasswordHash)&&body.newPasswordHash!==body.passwordHash,400,'invalid_password');
  else demand(typeof body.username==='string'&&/^[a-z][a-z0-9_]{0,127}$/.test(body.username),400,'invalid_request');
  return body;
}

// The public account name is never selected by the caller. The login mutex is held
// across both kernel calls. Logout rechecks the live session inside its transaction.
export async function changePassword(store,identity,token,ref,body,clearCookie){
  demand(token,401,'session_required');
  const {subject,sessionRef}=store.describeSession(token);
  demand(sessionRef===ref,401,'session_changed');
  const current={username:subject,passwordHash:body.passwordHash};
  try{
    demand((await identity('/password-check',current)).checked===true,503,'identity_unavailable');
  }catch(error){
    if(error.status===401)throw new AccessError(403,'current_password_invalid');
    throw error;
  }
  // Fail closed if the kernel connection drops while persisting the new password.
  // A failed pre-check never signs the user out. Never retry an ambiguous write.
  store.logoutAll(token,randomUUID(),ref);
  clearCookie();
  try{
    const reply=await identity('/password',{...current,newPasswordHash:body.newPasswordHash});
    if(reply.changed===true)return {changed:true};
  }catch{}
  throw new AccessError(503,'password_result_unknown');
}
