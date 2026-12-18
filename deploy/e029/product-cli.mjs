// Only the service-account helper may stage a closed candidate. Never echo a credential.
import {prepareProduct} from './scripts/release/e029/product.mjs';
const [source,subject,operation,destination,...extra] = process.argv.slice(2);
try {
  process.umask(0o077);
  if (extra.length || !source || !subject || !operation) throw Error('Invalid stage request');
  const request = {source,subject,operation};
  const preview = prepareProduct(request);
  const report = destination ? prepareProduct({...request,expected:preview.revision,destination}) : preview;
  console.log(JSON.stringify(report));
} catch (e) {
  const known = ['Account unavailable or revocation pending','Incomplete or unauthorized production binding',
    'Installation conflict or revoked','Application plan conflict','Production business conflict','Installation limit'];
  console.error(known.includes(e.message) ? e.message : 'E029 candidate rejected');
  process.exitCode=1;
}
