// Only the bundled schemas supply patterns and limits. Project inputs are plain
// JSON data. Do not resolve schema references or executable code from a project.
import manifest from './schema/manifest.v1.json' with { type: 'json' };
import task from './schema/task.v1.json' with { type: 'json' };
import ratio from './schema/ratio.v1.json' with { type: 'json' };

const rules = manifest.$defs;
const {resources, definitions} = manifest.properties;
const identifier = new RegExp(rules.identifier.pattern, 'u');
const version = new RegExp(rules.version.pattern, 'u');
const label = new RegExp(rules.displayName.pattern, 'u');
const basename = new RegExp(rules.sample.pattern, 'u');

function requireThat(condition, code) {
  if (!condition) throw new Error(code);
}

function record(value) {
  return value !== null && typeof value === 'object' &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function exact(value, keys) {
  return record(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
}

function list(value, spec) {
  return Array.isArray(value) && value.length >= spec.minItems && value.length <= spec.maxItems;
}

const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const id = value => matches(value, identifier);
const count = value => Number.isSafeInteger(value) && value >= 0;
const timestamp = value => count(value) && value <= task.$defs.timestamp.maximum;

function validateDefinition(d) {
  requireThat(record(d) && (d.template === 'task.v1' || d.template === 'ratio.v1'), 'invalid_template');
  const isTask = d.template === 'task.v1';
  const spec = isTask ? rules.taskDefinition : rules.ratioDefinition;
  requireThat(exact(d, spec.required), 'invalid_definition_fields');
  requireThat(id(d.id) && id(d.resource) && id(d.source_alias), 'invalid_identifier');
  requireThat(matches(d.version, version), 'invalid_definition_version');
  requireThat(matches(d.sample, basename), 'invalid_sample_name');
  requireThat(matches(d.display_name, label), 'invalid_display_name');
  requireThat(d.data_class === spec.properties.data_class.const, 'invalid_data_class');
  requireThat(rules.unit.enum.includes(d.count_unit), 'invalid_count_unit');
  requireThat(Number.isInteger(d.interval_seconds) && d.interval_seconds >= rules.interval.minimum &&
    d.interval_seconds <= rules.interval.maximum, 'invalid_interval');

  if (isTask) {
    requireThat(exact(d.dimensions, []), 'invalid_dimensions');
    return;
  }

  // Unknown outcomes stay in the denominator. No arbitrary expressions or field paths.
  requireThat(d.window_seconds === d.interval_seconds, 'invalid_window_seconds');
  requireThat(rules.success.enum.includes(d.numerator), 'invalid_numerator');
  requireThat(Array.isArray(d.denominator) && d.denominator.length === 3 &&
    d.denominator[0] === d.numerator && d.denominator[1] === 'failed' &&
    d.denominator[2] === 'unknown', 'invalid_denominator');
  requireThat(record(d.dimensions), 'invalid_dimensions');
  let combinations = 1;
  for (const [name, values] of Object.entries(d.dimensions)) {
    requireThat(rules.dimensionNames.enum.includes(name) &&
      list(values, spec.properties.dimensions.additionalProperties) &&
      values.every(id) && new Set(values).size === values.length, 'invalid_dimensions');
    combinations *= values.length;
    requireThat(combinations <= 64, 'dimension_budget_exceeded');
  }
}

export function validateManifest(value) {
  requireThat(exact(value, manifest.required), 'invalid_manifest_fields');
  requireThat(value.manifest_version === 1, 'invalid_manifest_version');
  requireThat(id(value.project_key) && id(value.owner), 'invalid_identifier');
  requireThat(matches(value.revision, version), 'invalid_revision');
  requireThat(list(value.resources, resources), 'invalid_resources');
  requireThat(list(value.definitions, definitions), 'invalid_definitions');

  const keys = new Set();
  for (const resource of value.resources) {
    requireThat(exact(resource, resources.items.required) && id(resource.key) &&
      resource.kind === 'task' && id(resource.feature) && id(resource.applies_when), 'invalid_resource');
    requireThat(!keys.has(resource.key), 'duplicate_resource');
    keys.add(resource.key);
  }

  const ids = new Set(), samples = new Set();
  for (const d of value.definitions) {
    validateDefinition(d);
    requireThat(keys.has(d.resource), 'unknown_resource');
    requireThat(!ids.has(d.id), 'duplicate_definition');
    requireThat(!samples.has(d.sample), 'duplicate_sample');
    ids.add(d.id);
    samples.add(d.sample);
  }
}

function validateTask(d, s) {
  requireThat(exact(s, task.required) && s.schema_version === 1, 'invalid_task_fields');
  requireThat(s.task_key === d.resource, 'task_binding_mismatch');
  requireThat(timestamp(s.observed_at), 'invalid_observed_at');
  // Follow the existing application v1 collector's five-second tolerance.
  for (const time of [s.last_heartbeat_at, s.last_success_at]) {
    requireThat(time === null || (timestamp(time) && time <= s.observed_at + 5000), 'invalid_task_clock');
  }
  const age = s.oldest_pending_age_seconds;
  requireThat((s.backlog === null && age === null) ||
    (count(s.backlog) && count(age) && (s.backlog > 0 || age === 0)), 'invalid_task_backlog');
}

function validateRatio(d, s) {
  requireThat(exact(s, ratio.required) && s.schema_version === 1, 'invalid_ratio_fields');
  requireThat(s.definition_id === d.id && s.definition_version === d.version &&
    s.resource_key === d.resource, 'ratio_binding_mismatch');
  requireThat(timestamp(s.observed_at) && timestamp(s.window_start) && timestamp(s.window_end) &&
    s.window_end <= s.observed_at && s.window_end - s.window_start === d.window_seconds * 1000,
  'invalid_ratio_window');
  requireThat(exact(s.dimensions, Object.keys(d.dimensions)) &&
    Object.entries(s.dimensions).every(([key, value]) => d.dimensions[key].includes(value)),
  'dimension_mismatch');
  requireThat(exact(s.counts, d.denominator) && d.denominator.every(key => count(s.counts[key])),
    'invalid_ratio_counts');
  // Zero is a valid sample size. Leave it for callers to represent as no_samples.
  const total = d.denominator.reduce((n, key) => n + s.counts[key], 0);
  requireThat(Number.isSafeInteger(total), 'ratio_overflow');
}

export function validateSample(definition, value) {
  validateDefinition(definition);
  if (definition.template === 'task.v1') validateTask(definition, value);
  else validateRatio(definition, value);
}
