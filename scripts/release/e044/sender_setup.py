"""Owner-only local handoff to the existing Mac E037 sender. No network or sample operations."""
import fcntl
import hashlib
import json
import os
import re
import stat
import subprocess
import tempfile

from observe import KNOWN, require, unique
from peer_kit import private_file


def private_dir(folder):
    info = folder.lstat()
    require(folder.resolve(strict=True)==folder and stat.S_ISDIR(info.st_mode)
            and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o700)


def private_read(path):
    require(stat.S_IMODE(path.lstat().st_mode)==0o600)
    return private_file(path)


def validate_scope(grant, receipt, decision, draft):
    approval = receipt['approval']
    require(grant['test']=='configured' and grant['revision']=='1.2.0'
            and grant['manifestSha256']==KNOWN['1.2.0']
            and approval['businessId']=='vite-ai' and approval['environment']=='test'
            and approval['installationId']=='vite-ai-test-e034' and approval['subject']=='operator'
            and approval['audience']=='mily-os/resource-test/v1'
            and sorted(approval['resources'])==['approval-notice','moment-execution','wechat-execution']
            and all(approval[k]==grant[k] for k in ('planRevision','manifestSha256','issuedAt','expiresAt'))
            and decision['requestId']==draft['id'] and draft['environment']=='test'
            and draft['project_key']=='vite-ai' and draft['installation_id']=='vite-ai-test-e034')


def persist(folder, token):
    require(re.fullmatch(rb'[0-9a-f]{64}',token))
    private_dir(folder.parent)
    folder.mkdir(mode=0o700,exist_ok=True)
    private_dir(folder)
    path = folder/'collector-token'
    # Use the sender's existing advisory lock. Preserve its stream, queued bytes and counters.
    with os.fdopen(os.open(folder/'lock',os.O_CREAT|os.O_NOFOLLOW|os.O_RDWR,0o600),'r+b') as writer:
        s = os.fstat(writer.fileno())
        require(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and s.st_uid==os.getuid()
                and stat.S_IMODE(s.st_mode)==0o600)
        fcntl.flock(writer,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if os.path.lexists(path):
            if private_read(path)!=token:
                raise SystemExit('微搭 AI 测试目录有其他凭据，已保留原件。请维护人先核对旧身份及队列。')
            return
        for state in folder.glob('state*.json'):
            if json.loads(private_read(state),object_pairs_hook=unique)['pending'] is not None:
                raise SystemExit('存在未确认批次。请先核对原队首，未修改测试凭据。')
        # Publish a complete file without ever replacing an existing path.
        with tempfile.NamedTemporaryFile(dir=folder) as tmp:
            tmp.write(token)
            tmp.flush()
            os.fsync(tmp.fileno())
            os.link(tmp.name,path)
        require(private_read(path)==token)


def install(source, owner, grant, draft):
    private_dir(owner)
    receipt = json.loads(private_read(owner/'receipt.json'),object_pairs_hook=unique)
    decision = json.loads(private_read(owner/'decision.json'),object_pairs_hook=unique)
    validate_scope(grant,receipt,decision,draft)
    require(source.resolve(strict=True)==source and source.name=='monitoring' and source.parent.name=='vite-ai-site')
    folder = source/'.local/e035-test'
    # Refuse a tracked destination or an unprotected checkout.
    subprocess.run(['git','-C',source,'check-ignore','-q','--','.local/e035-test/collector-token'],
                   check=True,timeout=5,env={'PATH':os.environ['PATH']})
    token = private_read(owner/'collector-token')
    require(hashlib.sha256(token).hexdigest()==receipt['approval']['collectorDigest'])
    persist(folder,token)
