"""Mac owner console for E042. Never grants, controls services or sends samples."""
from contextlib import contextmanager, redirect_stdout
from datetime import datetime, timedelta, timezone
from io import StringIO
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import handoff
import active
import observe as obs
from peer_kit import private_file
from observe import count, require

ROUND = obs.ROOT/'.local/e044/vite-ai-test'
SOURCE = handoff.joint.WORK/'monitoring'
KIT = 'mily-os-agent-kit-e037-ff1b99dca530.tar.gz'
PINS = {
    'e037.py':'eb28ce7147b86632f5fad1c81bac669cc9c2365b8d425223ec9bd2bbbec7d4dc',
    'review.py':'0b7cb70edbacd827d315f3a9ec20aa4a50f228021802eff2937909f629ae5a8d',
    'v2_test.py':'f0ef9b44f0fee62c01e3ee9034d5416dae5dac640d039e88724920dbaff6041c',
    'manifest.json':obs.KNOWN['1.1.0'],
    'candidates/1.2.0/manifest.json':obs.KNOWN['1.2.0'],
}
COUNTS = dict(approval_delivery=1440, notice_send=96, wechat_execution=288, moment_execution=144)


def parse(raw):
    require(0 < len(raw) <= 131072)
    return json.loads(raw, object_pairs_hook=obs.unique)


@contextmanager
def isolated_peer():
    # Only these three reviewed modules, the kit and the six pinned samples.
    # The project itself performs an exact byte check on each sample.
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp).resolve()
        for name, pin in PINS.items():
            data = private_file(SOURCE/name)
            require(hashlib.sha256(data).hexdigest() == pin)
            dest = work/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(data)
            if dest.name == 'manifest.json':
                for definition in parse(data)['definitions']:
                    filename = definition['sample']
                    require(re.fullmatch('[a-z-]+[.]sample[.]json',filename))
                    dest.with_name(filename).write_bytes(private_file((SOURCE/name).with_name(filename)))
        kit = private_file(obs.ROOT/'artifacts/e037-agent-kit'/KIT)
        require(hashlib.sha256(kit).hexdigest() == 'ff1b99dca53057c429d1212c8679b72f6bb8e6f78ccc9a88c97e5e6a29420acf')
        (work/KIT).write_bytes(kit)

        def offline(action, *args):
            require(action in ('prepare','check','confirm'))
            return parse(subprocess.check_output([sys.executable,'-I','-B',work/'e037.py','--kit',work/KIT,action,*args],
                         cwd=work,env=dict(HOME=str(work),PATH=os.environ['PATH']),stdin=subprocess.DEVNULL,timeout=60))
        yield work,offline


def private_dir(path):
    require(path.resolve(strict=True)==path and path.is_dir() and path.stat().st_uid==os.getuid()
            and not path.stat().st_mode & 0o077)


def inspect(info, folder, peer):
    private_dir(folder)
    for name in ('local.json','draft.json'):
        private_file(folder/name)
    remote = peer('check',folder)
    plan = handoff.candidate(info,[folder/'draft.json'])
    require(plan['counts']==COUNTS and remote['request']==plan['requestDigest']
            and remote['manifest_sha256']==plan['target'] and remote['proposed_plan']==plan['proposedPlan']
            and remote['action']=='change' and remote['activated'] is False)
    return plan


def stage(info, folder, receipt, peer):
    before = parse(private_file(receipt))
    require(before == baseline(info) and type(before['format']) is int)
    if not os.path.lexists(folder):
        peer('prepare',receipt,folder)
    plan = inspect(info,folder,peer)
    meta = parse(private_file(folder/'local.json'))
    require(meta['before']==before and meta['expected']['plan_revision']==plan['proposedPlan'])
    return plan


def baseline(info):
    return dict(format=1,project_key='vite-ai',environment='test',state='active',reason=None,
                revision='1.1.0',manifest_sha256=info['manifest'],base_sha256=None,plan_revision=info['plan'])


def review_match(info, plan, draft, review):
    require(review['action']=='change' and review['businessId']=='vite-ai' and review['environment']=='test'
            and review['installationId']=='vite-ai-test-e034' and review['basePlan']==info['plan']
            and review['baseSha256']==plan['base'] and review['manifestSha256']==plan['target']
            and review['revision']=='1.2.0' and review['planRevision']==plan['proposedPlan']
            and review['requestId']==draft['id'] and review['requestDigest']==plan['requestDigest']
            and review['expiresAt']==plan['expiresAt'] and re.fullmatch('[a-f0-9]{64}',review['reviewId'])
            and review['rotateBothKeys'] is True and review['requiresBriefStop'] is True
            and review['activated'] is False and review['series']==4 and review['dailyPoints']==1968
            and review['remainingPoints']==32 and count(review['todayRemaining'])>=4
            and count(review['todayUsed'])+review['todayRemaining']==2000)
    manifest = parse(draft['proposal']['manifest_json'])
    require(review['definitions']==manifest['definitions'] and review['conditions']==manifest['resources']
            and review['owner']==manifest['owner']
            and sorted(review['resources'])==['approval-notice','moment-execution','wechat-execution'])


def confirm(folder, receipt, peer, plan):
    result = peer('confirm',folder,receipt)
    require(result['state']=='active' and result['receipt']=='matched' and result['reported'] is False
            and result['plan_revision']==plan['proposedPlan'] and result['authenticity']=='not_checked')


def rehearse(info, work, peer):
    # No synthetic receipt or approvable draft is exported from this temporary directory.
    folder, before, after = work/'lab',work/'before.json',work/'after.json'
    before.write_text(json.dumps(baseline(info)))
    plan = stage(info,folder,before,peer)
    require(stage(info,folder,before,peer)==plan)
    raw = private_file(folder/'draft.json')
    lab = parse(subprocess.check_output(['node',HERE/'rehearse.mjs',handoff.ALPHA/'manifest.json','--peer'],
                                        input=raw,timeout=40))
    require(lab['temporaryRegistry'] is True and lab['before']==baseline(info))
    review_match(info,plan,parse(raw),lab['review'])
    after.write_text(json.dumps(lab['after']))
    confirm(folder,after,peer,plan)
    print(json.dumps(dict(offline=True,scope='vite-ai/test',revision='1.2.0',sameDraft=True,
        review='matched',confirm='matched',counts=plan['counts'],reported=False,productionV2=False)))


def active_receipt(work,version):
    # Let the existing interactive operator handle the private locator and authentication.
    require(sys.stdin.isatty())
    path = work/'active.json'
    raw = subprocess.check_output([sys.executable,'-I','-B',HERE.parent/'e039/active.py','--e042',version])
    require(parse(raw)['revision']==version)
    path.write_bytes(raw)
    return path


def live_grant():
    # Obtain the exact activation metadata from the pinned B status response.
    # Never use the timestamp/order of a local directory as proof of activation.
    print('只读核对 B 当前测试登记。无需输入回执编号。',flush=True)
    raw = obs.fetch(obs.command())
    report = obs.assess(raw,time.time_ns()//1000000)
    obs.save(report)
    test = report['test']
    print('vite-ai/test',test['state'],test.get('revision',''),flush=True)
    if test['next'] not in ('probe_baseline_before_draft','probe_four_series_before_test'):
        sys.exit('B 当前没有可继续的已知活动测试计划。请核对登记状态，未使用本地凭据。')
    return [parse(line) for line in raw.splitlines() if line.strip()][4]['resources']


def match_receipt(home, grant, plan, now):
    private_dir(home)
    version = grant['revision']
    require(grant['test']=='configured' and version in obs.KNOWN and
            grant['manifestSha256']==obs.KNOWN[version] and grant['planRevision']==plan and
            re.fullmatch('[0-9a-f]{64}',plan) and 0<count(grant['issuedAt'])<=now<count(grant['expiresAt']))
    expected = dict(audience='mily-os/resource-test/v1',businessId='vite-ai',environment='test',
                    installationId='vite-ai-test-e034',subject='operator',
                    **{k:grant[k] for k in ('issuedAt','expiresAt','manifestSha256','planRevision')})
    matches = []
    for folder in home.iterdir():
        if not re.fullmatch('[0-9a-f]{32}',folder.name):
            continue
        private_dir(folder)
        path = folder/'receipt.json'
        if not os.path.lexists(path):
            continue  # Locally interrupted before a receipt was issued.
        require(not path.lstat().st_mode & 0o077)
        approval = parse(private_file(path))['approval']
        if all(approval.get(k)==v for k,v in expected.items()):
            matches.append(folder.name)
    if len(matches)!=1:
        sys.exit('没有唯一匹配 B 当前签发记录的本机回执。请核对原签发 Mac 或其备份。未尝试其他凭据。')
    return matches[0]


def resume_receipt(field, info, grant, plan):
    receipt = match_receipt(field.owner_home(),grant,plan,time.time_ns()//1000000)
    return probe_receipt(field,info,grant,receipt)


def probe_receipt(field, info, grant, receipt):
    moment = datetime.fromtimestamp(grant['issuedAt']/1000,timezone(timedelta(hours=8)))
    print('唯一匹配的授权签发于',moment.isoformat(timespec='milliseconds'),'，正在核对 HTTPS 生效计划。',flush=True)
    try:
        # One call only, for the matching receipt. Do not echo the locator or retry other tokens.
        with StringIO() as buf, redirect_stdout(buf):
            return active.export(grant['revision'],receipt,field,info,obs.ROOT/'artifacts/e044-test-active')
    except Exception as exc:
        sys.exit('已匹配签发记录，但实时计划核验失败。请检查本机授权文件与 HTTPS，未切换或重试。'+type(exc).__name__)


def main(args):
    require(args in (['prepare'],['confirm'],['rehearse'],['resume'],['setup-sender']))
    obs.select_diagnosis_release()
    field,info = obs.verified_operator()
    handoff.candidate(info,[])
    with isolated_peer() as (work,peer):
        if args==['rehearse']:
            return rehearse(info,work,peer)
        ROUND.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        private_dir(ROUND.parent)
        grant = None
        if args in (['resume'],['setup-sender']):
            require(sys.stdin.isatty())
            grant = live_grant()
        if args==['setup-sender']:
            if grant['revision']!='1.2.0':
                sys.exit('B 尚未切换到 1.2.0，未配置测试采集凭据。')
            from sender_setup import install
            plan = inspect(info,ROUND,peer)
            home = field.owner_home()
            locator = match_receipt(home,grant,plan['proposedPlan'],time.time_ns()//1000000)
            after = probe_receipt(field,info,grant,locator)
            confirm(ROUND,after,peer,plan)
            install(SOURCE,home/locator,grant,parse(private_file(ROUND/'draft.json')))
            print('1.2.0 生效回执已匹配。仅在此 Mac 配置微搭 AI 测试采集凭据，未发送样例。')
            return
        if args==['confirm'] or (grant and grant['revision']=='1.2.0'):
            if not (ROUND/'draft.json').is_file():
                sys.exit('已进入 1.2.0 确认阶段，须在原申请目录确认。请勿重新登记或切换。')
            plan = inspect(info,ROUND,peer)
            after = resume_receipt(field,info,grant,plan['proposedPlan']) if grant else active_receipt(work,'1.2.0')
            confirm(ROUND,after,peer,plan)
            print('B 的 1.2.0 生效回执已与微搭 AI 原申请核对。尚未发送样例。')
            print('微搭 AI 本机确认目录',ROUND)
            return
        before = resume_receipt(field,info,grant,info['plan']) if grant else active_receipt(work,'1.1.0')
        plan = stage(info,ROUND,before,peer)
        path = ROUND/'draft.json'
        print('微搭 AI 申请与平台四项定义一致，正在只读核对 B 上的基线与今日余量。',flush=True)
        raw = subprocess.check_output([sys.executable,'-I','-B',obs.BUNDLE/'field.py','review-test',path],
                                      timeout=180)
        require(0 < len(raw) <= 65536)
        review = parse(raw.splitlines()[-1])['review']
        require(inspect(info,ROUND,peer)==plan)
        review_match(info,plan,parse(private_file(path)),review)
        print('vite-ai/test · 1.1.0 → 1.2.0 · 审批提醒、通知投递率、公众号执行、企微朋友圈执行')
        print('计划 1,968 / 2,000 点，今日实际剩余',review['todayRemaining'],'点。仅审核，尚未切换。')
        print('原申请摘要',plan['requestDigest'],'目标计划',plan['proposedPlan'])
        print('维护人确认两套测试身份可轮换、旧批次已处理、B 可短暂停写后，单独执行下行。私有编号留在本机。')
        print(shlex.join(['bash','artifacts/e042-platform/field.sh','approve-test',str(path),review['reviewId']]))
        print('成功后执行 pnpm --silent platform:e044:test resume 自动匹配新回执并核对 1.2.0。')


if __name__=='__main__':
    os.umask(0o077)
    try:
        main(sys.argv[1:])
    except Exception as exc:
        sys.exit('未完成四项测试接入，请核对版本、当前授权、申请有效期与本机文件。未执行签发或上报。'+type(exc).__name__)
