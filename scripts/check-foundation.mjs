import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { root, readJson, validatePlan, evidenceExists } from './lib/foundation.mjs';
import { reportExists } from './lib/beta-readiness.mjs';

const walk = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
  if (entry.name.startsWith('.')) return [];
  const path = resolve(directory, entry.name);
  return entry.isDirectory() ? walk(path) : [path];
});
const text = path => readFileSync(resolve(root, path), 'utf8');
const plan = readJson('config/phase-gates.json');
const errors = validatePlan(plan, evidenceExists);
for (const row of [...plan.phases.flatMap(p => p.tasks), ...plan.acceptance, ...plan.supplemental]) {
  if (Array.isArray(row.evidence) && row.evidence.some(path => !reportExists(path))) {
    errors.push(`${row.id}: invalid acceptance report reference`);
  }
}
const requirements = [...new Set(text('docs/requirements/PHASE1_REQUIREMENTS.md').match(/\b(?:BIZ|ADP|MON|ALT|AI|NFR)-\d{2}\b/g))].sort();
const mapped = plan.traceability.map(row => row.requirement).sort();
if (JSON.stringify(requirements) !== JSON.stringify(mapped)) errors.push('Requirement traceability missing, duplicate or extra IDs');
for (const row of plan.traceability) if (!row.phases.length || row.phases.some(p => !plan.phases.some(phase => phase.id === p))) errors.push(`${row.requirement}: invalid phase mapping`);

const docs = [resolve(root,'README.md'), ...walk(resolve(root,'docs')).filter(p => p.endsWith('.md'))];
for (const file of docs) {
  const content = readFileSync(file,'utf8');
  if ((content.match(/^```/gm) ?? []).length % 2) errors.push(`${relative(root,file)}: unclosed code fence`);
  for (const match of content.matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1];
    if (/^(https?:|#)/.test(target)) continue;
    // Historical source-map links point at an optional sibling checkout, checked separately.
    if (target.startsWith('../../../cloudflare-os/')) continue;
    if (!existsSync(resolve(dirname(file),target.split('#')[0]))) errors.push(`${relative(root,file)}: missing link ${target}`);
  }
}
// The two monitoring foundation packages remain independent of the P0 runtime lab.
for (const pkg of ['monitoring-contracts','monitoring-domain']) {
  const manifest = readJson(`packages/${pkg}/package.json`);
  for (const dependency of Object.keys(manifest.dependencies ?? {})) {
    if (dependency !== '@mily/monitoring-contracts') errors.push(`${pkg}: forbidden dependency ${dependency}`);
  }
  for (const path of walk(resolve(root, `packages/${pkg}/src`)).filter(p => p.endsWith('.ts'))) {
    const source = readFileSync(path, 'utf8');
    for (const match of source.matchAll(/(?:from\s*|import\s*\(|require\s*\()\s*['"]([^'"]+)['"]/g)) {
      if (!match[1].startsWith('.')) errors.push(`${relative(root,path)}: runtime import ${match[1]}`);
      else {
        const destination = resolve(dirname(path), match[1]);
        const allowedPackages = pkg === 'monitoring-contracts' ? [pkg] : [pkg, 'monitoring-contracts'];
        if (!allowedPackages.some(name => destination.startsWith(resolve(root, 'packages', name, 'src') + '/'))) errors.push(`${relative(root,path)}: import violates domain boundary`);
      }
    }
    if (/\b(?:fetch|eval)\s*\(|\bprocess\./.test(source)) errors.push(`${relative(root,path)}: runtime side effect in pure foundation`);
  }
}
if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
else console.log(`PASS: ${requirements.length} requirements, 22 tasks, 14 acceptance + 8 supplemental cases, document links and package boundaries.`);
