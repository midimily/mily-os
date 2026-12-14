"""Record the enclosing test cgroup after each stage, including failed stages."""
import json, pathlib, sys
root=pathlib.Path('/sys/fs/cgroup')
result={'stage':sys.argv[1], 'stageExitCode':int(sys.argv[2]), 'errors':{}}
for name in ['memory.max','memory.current','memory.peak','memory.swap.max']:
    try:
        value=(root/name).read_text().strip()
        result[name]=value if value=='max' else int(value)
    except OSError as error: result['errors'][name]=str(error)
for name in ['memory.events','memory.stat','cpu.stat']:
    try: result[name]={key:int(value) for key,value in (line.split() for line in (root/name).read_text().splitlines())}
    except OSError as error: result['errors'][name]=str(error)
pathlib.Path('/lab/metrics-'+sys.argv[1]+'.json').write_text(json.dumps(result,indent=2)+'\n')
