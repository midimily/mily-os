import {resourceRoutes} from './edge.mjs';

// The old rehearsal may never enable a network-facing activation.
export function pilotRoutes(options) {
  return resourceRoutes({...options,activation:undefined}).handle;
}
