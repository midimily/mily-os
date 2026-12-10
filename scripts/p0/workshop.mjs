import { runLab } from './lab-runner.mjs';
const mode = process.argv[2] ?? '--docker';
if (process.argv.length > 3 || !['--local', '--docker'].includes(mode)) throw new Error('Usage: pnpm p0:workshop [--local|--docker]');
const { prepareWorkshop } = await import('./workshop-prepare.mjs');
const prepared = await prepareWorkshop();
await runLab({ ...prepared, mode, kind: 'workshop', expectedTests: 7 });
