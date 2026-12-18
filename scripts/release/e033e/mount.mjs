import {IdentityStore} from '../../../p0/identity/store.mjs';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {readPrivate} from '../../../p0/platform/private-file.mjs';
import {pilotRoutes} from '../../../p0/platform/pilot.mjs';
import {startPulse} from '../../../p0/platform/self-check.mjs';

// Loaded only from the ephemeral test application. No request may supply these paths.
export function mount(createLoopbackServer,options,handler) {
  const {bindings,scope}=readPrivate('pilot.json');
  const identity=new IdentityStore('identity.sqlite');
  const registry=new PlatformRegistry('pilot.sqlite');
  const route=pilotRoutes({registry,identity,scope,bindings,origin:'https://mily.midimily.com:8447'});
  const server=createLoopbackServer(options,(req,res)=>route(req,res,handler));
  const stop=startPulse(registry);
  server.once('close',()=>{stop();registry.close();identity.close();});
  return server;
}
