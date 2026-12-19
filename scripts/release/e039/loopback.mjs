// A separate entry, never selected by the VPS packager.
import {startWeb} from '../../../p0/alpha/web-service.mjs';
import {createLoopbackServer} from '../../../deploy/e033f/https-guard.mjs';
import {openDualResources} from '../../../p0/platform/runtime.mjs';

startWeb(createLoopbackServer,options=>openDualResources(options,MILY_OPERATOR_PUBLIC_KEY,MILY_LAB_PUBLIC_KEY));
