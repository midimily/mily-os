// This bundle has a test verifier only. It cannot run the public listener.
import {createServer} from 'node:https';
import {startWeb} from '../alpha/web-service.mjs';
import {read,config} from '../alpha/release.mjs';
import {openHostPool} from '../collector/host-pool.mjs';
import {openCatalog} from './catalog.mjs';
import {openIntake} from './intake.mjs';

const site=config(read('config.json'));
if(site.listenHost!=='127.0.0.1'||new URL(site.origin).hostname!=='localhost')
  throw Error('beta_loopback_required');
const intake=openIntake(process.cwd());
startWeb(createServer,args=>openCatalog({...args,intake},MILY_BETA_TEST_PUBLIC_KEY),{
  openHostPool:(instance,stored)=>openHostPool(instance,stored,intake)
});
