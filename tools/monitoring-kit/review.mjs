import {isDeepStrictEqual as same} from 'node:util';
import {dirname, join} from 'node:path';
import {validateManifest, validateSample} from './contract.mjs';
import {readJson} from './input.mjs';

export const MANIFEST_BYTES = 128 * 1024;

export function review(path, {includeFixtures = false} = {}) {
  const {value:manifest, sha256, text} = readJson(path, MANIFEST_BYTES, includeFixtures);
  const samples = [];
  const result = reviewManifest(manifest, sha256, definition => {
    const {value} = readJson(join(dirname(path), definition.sample));
    if (includeFixtures) samples.push(value);
    return value;
  });
  // Return only the bytes and fixtures already checked, without reopening paths.
  return includeFixtures ? {...result, manifestJson:text, samples} : result;
}

// The platform agent can price a declaration without access to any samples.
export function estimate(manifest, sha256) {
  validateManifest(manifest);
  let series = 0, dailyPoints = 0;
  const definitions = manifest.definitions.map(d => {
    const combinations = Object.values(d.dimensions).reduce((n, a) => n * a.length, 1);
    const points = Math.ceil(86400 / d.interval_seconds) * combinations;
    series += combinations;
    dailyPoints += points;
    return {id:d.id,template:d.template,combinations,dailyPoints:points};
  });
  return {manifest,report:{revision:manifest.revision,sha256,series,dailyPoints,definitions}};
}

// Shared by the local file reader and the platform's data-only proposal validator.
export function reviewManifest(manifest, sha256, sampleFor) {
  const result = estimate(manifest,sha256);
  manifest.definitions.forEach((definition,index) => {
    try {
      const value = sampleFor(definition, index);
      validateSample(definition, value);
      const preview = result.report.definitions[index];
      if (definition.template === 'ratio.v1') {
        const total = definition.denominator.reduce((n, key) => n + value.counts[key], 0);
        preview.sampleRatio = total === 0 ? null : value.counts[definition.numerator] / total;
        preview.sampleQuality = total === 0 ? 'no_samples' : 'measured';
      } else {
        preview.unknownFields = Object.values(value).filter(v => v === null).length;
      }
    } catch (error) {
      error.sampleIndex = index;
      throw error;
    }
  });
  return result;
}

function compareVersion(left, right) {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  return a[0]-b[0] || a[1]-b[1] || a[2]-b[2];
}

// Cost and compatibility hints only. The publisher has no knowledge of effective grants.
export function compare(previous, candidate) {
  const older = previous.manifest, newer = candidate.manifest;
  if (older.project_key !== newer.project_key) throw Error('different_project');
  const change = compareVersion(newer.revision, older.revision);
  if (change < 0) throw Error('revision_regression');
  if (!change && previous.report.sha256 !== candidate.report.sha256) throw Error('revision_conflict');
  const before = new Map(older.definitions.map(d => [d.id, d]));
  const added = [], changed = [], reviewReasons = new Set();
  if (newer.owner !== older.owner) reviewReasons.add('owner_changed');
  const oldResources = new Map(older.resources.map(r => [r.key,r]));
  if (newer.resources.length !== older.resources.length ||
      newer.resources.some(r => !same(oldResources.get(r.key), r))) reviewReasons.add('resources_changed');

  for (const definition of newer.definitions) {
    const prior = before.get(definition.id);
    if (!prior) {
      added.push(definition.id);
      reviewReasons.add('check_grants_and_quota');
      continue;
    }
    before.delete(prior.id);
    if (same(prior,definition)) continue;
    changed.push(definition.id);
    if (compareVersion(definition.version, prior.version) < 0) throw Error('definition_regression');
    const major = definition.version.split('.')[0] !== prior.version.split('.')[0];
    const semantics = ['resource','template','count_unit','window_seconds','numerator','denominator','dimensions'];
    if (!major && semantics.some(k => !same(definition[k],prior[k]))) throw Error('major_version_required');
    if (major) reviewReasons.add('definition_major_changed');
    if (definition.source_alias !== prior.source_alias) reviewReasons.add('binding_changed');
    if (definition.interval_seconds !== prior.interval_seconds) reviewReasons.add('cadence_changed');
  }
  const removed = [...before.keys()];
  if (removed.length) reviewReasons.add('retirement_required');
  return {
    from:previous.report.revision, to:candidate.report.revision, added, changed, removed,
    seriesDelta:candidate.report.series-previous.report.series,
    dailyPointsDelta:candidate.report.dailyPoints-previous.report.dailyPoints,
    reviewReasons:[...reviewReasons]
  };
}
