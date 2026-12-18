// The build supplies a public verification key. No bearer tokens, private key,
// model adapter or HTTP provisioning operations are part of this application.
import {startWeb} from '../alpha/web-service.mjs';
import {createServer,createLoopbackServer} from '../../deploy/e033f/https-guard.mjs';
import {openResources} from './runtime.mjs';
import {read,config} from '../alpha/release.mjs';

const c=config(read('config.json'));
startWeb(c.listenHost==='127.0.0.1'?createLoopbackServer:createServer,
  args=>openResources(args,MILY_OPERATOR_PUBLIC_KEY));
