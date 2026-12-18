// Fixed cadence, no catch-up work. Wall-clock time is used only for evidence and queue deadlines.
import {periodMs} from '../e030/passive.mjs';

export async function continuous({tick, clock, wait, stopped, emit}) {
  let busy = 0, failed = 0;
  while (!stopped()) {
    const start = clock();
    const result = await tick();
    if (stopped()) break;
    if (result.event === 'halt') {
      emit(result);
      return 'halt';
    }
    if (result.event === 'skipped') busy++;
    else busy = 0;
    if (result.event === 'failed') failed++;
    if (['reported', 'replayed'].includes(result.event)) failed = 0;
    const minutes = Math.max(busy >= 3 ? 5 : 1, failed ? Math.min(15, 2 ** Math.min(failed - 1, 4)) : 1);
    const delay = Math.max(minutes, Math.floor((clock() - start) / periodMs) + 1) * periodMs;
    emit({...result, nextSeconds:delay / 1000});
    if (stopped()) break;
    await wait(Math.max(0, start + delay - clock()));
  }
  return 'stopped';
}
