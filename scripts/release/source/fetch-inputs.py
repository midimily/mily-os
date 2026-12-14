"""Fetch exact public build inputs; never resolves latest or executes downloaded code."""
import base64, hashlib, json, pathlib, urllib.request
root = pathlib.Path('.local/source-inputs')
root.mkdir(parents=True, exist_ok=True)
for name, pin in json.load(open('config/source-build-inputs.json')).items():
    target = root / (name + '.tgz')
    data = target.read_bytes() if target.exists() else urllib.request.urlopen(pin['url'], timeout=120).read()
    if pin['integrity'] != 'sha512-' + base64.b64encode(hashlib.sha512(data).digest()).decode():
        raise ValueError('Input integrity mismatch: ' + name)
    if not target.exists():
        with target.open('xb') as f: f.write(data)
    print(name, len(data), 'verified')
