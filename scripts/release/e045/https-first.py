"""Run the peer's verified tick and HTTPS client against the loopback receiver only."""
import os
from pathlib import Path
import socket
import sys


def local_only(event, args):
    if event == 'socket.connect' and args[1] == ('127.0.0.1', 8447):
        return
    if event.startswith(('socket.', 'os.system', 'os.exec', 'os.spawn')) and event != 'socket.__new__':
        raise RuntimeError('loopback_only')
    if event.startswith('subprocess.') and not (event == 'subprocess.Popen' and args[0] == 'openssl'
            and args[1][:4] == ['openssl', 'pkeyutl', '-verify', '-pubin']):
        raise RuntimeError('verification_only')


def loopback(host, port, *args, **kwargs):
    if (host, port) != ('mily.midimily.com', 8447):
        raise RuntimeError('unexpected_target')
    return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', ('127.0.0.1', 8447))]


os.umask(0o077)
socket.getaddrinfo = loopback
sys.addaudithook(local_only)
home = Path.cwd()
sys.path.insert(0,str(home))
import binding
import sender

cfg = binding.parse(sys.stdin.buffer.read(8192))
envelope = cfg['envelope']
(home/'collector-token').write_text(envelope['collector'], encoding='ascii')
(home/'grant.json').write_text(envelope['grant'], encoding='ascii')
# Only a temporary trust root in this test process. Keep the delivery bytes intact.
lab = home/'fixture'
lab.mkdir()
(lab/'manifest.json').write_bytes((home/'manifest.json').read_bytes())
(lab/'operator.pem').write_text(cfg['public'], encoding='ascii')
binding.ROOT = lab
binding.OPERATOR = binding.sha((lab/'operator.pem').read_bytes())
auth, token, digest = sender.credentials(home)
binding.require(digest == envelope['grantSha256'])
outbox = home/'outbox'
outbox.mkdir()
events = []
sent = []


def read():
    binding.require(events == ['plan'])
    events.append('read')
    at = sender.wall()
    return f"{at}\t{at-15000}\t2\t2\t86\n".encode("ascii")


def transport(body=None):
    result = binding.request(token,body)
    if body is None:
        events.append('plan')
    else:
        events.append('sent')
        sent.append(binding.parse(body))
    return result


def tick(guard):
    return sender.tick(outbox, auth, '1'*32, 'boot', read, transport, guard)


binding.require(tick(lambda _: 'storage')['event']=='pressure' and not events)
result = tick(lambda _: None)
binding.require(result['event']=='collected' and result['ack']=='stored' and result['ackSeq']==1)
binding.require(result['halt'] is None and result['queued']==0 and result['confirmed']==1)
binding.require(tick(lambda _: None)['event']=='not_due' and events==['plan','read','sent'])
print(binding.encode(dict(body=sent[0],ack=sender.status(outbox))).decode('ascii'))
