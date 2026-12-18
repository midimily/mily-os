// Finalize the page before signing it. The ID covers the unlabelled inputs, then
// the signed inventory covers the exact labelled page, including its timestamp.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const local = '<footer class="wrap build" aria-label="平台版本">米立 AI · 本地开发构建，尚未生成发布版本</footer>';

export function releaseMetadata(inputs, builtAt = new Date().toISOString()) {
  const {version} = inputs;
  assert.match(version, /^0\.1\.0-alpha\.1-test\.(e[0-9]{3}(?:r[0-9]+)?)$/);
  assert.equal(new Date(builtAt).toISOString(), builtAt);
  const prefix = version.split('.').at(-1).split('r')[0];
  const digest = createHash('sha256').update(JSON.stringify({inputs,builtAt})).digest('hex');
  return {version,builtAt,releaseId:prefix+'-'+digest.slice(0,24)};
}

export function stampPage(html,{version,builtAt,releaseId}) {
  assert.match(releaseId,/^e[0-9]{3}-[a-f0-9]{24}$/);
  assert.match(version,/^0\.1\.0-alpha\.1-test\.e[0-9]{3}(?:r[0-9]+)?$/);
  assert.equal(version.split('.').at(-1).split('r')[0],releaseId.split('-')[0]);
  assert.match(builtAt,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal(new Date(builtAt).toISOString(),builtAt);
  assert.equal(html.split(local).length,2,'Expected exactly one unlabelled footer');
  const localTime = new Date(Date.parse(builtAt)+8*3600000).toISOString().slice(0,19).replace('T',' ');
  return html.replace(local,`<footer class="wrap build" aria-label="平台版本">
    <strong>米立 AI · ${version}</strong>
    <span>构建时间 <time datetime="${builtAt}">${localTime} UTC+8</time></span>
    <span>Release ID <code>${releaseId}</code></span>
  </footer>`);
}
