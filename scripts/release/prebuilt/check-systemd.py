#!/usr/bin/env python3
"""Real systemd controller fixture in the dedicated VM; never an application test.

Run as root with: check-systemd.py /absolute/vps.py /new/private/report.json
An explicitly supplied --reuse-fixture-report /prior/root-owned/report.json may
authorize reusing only the inactive identity created by that successful fixture.
Ubuntu/aarch64 is intentional. The production Debian/amd64 guard must reject
this environment; only the stop dispatch tests substitute that guard explicitly.
"""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import pwd
import re
import subprocess
import sys
import time
import uuid


def require(value, message):
    if not value:
        raise RuntimeError(message)


def main():
    require(len(sys.argv) in (3, 5) and os.geteuid() == 0, 'Root fixture: helper.py new-report.json [--reuse-fixture-report prior.json]')
    helper_path, report_path = map(Path, sys.argv[1:3])
    prior = None
    prior_hash = None
    if len(sys.argv) == 5:
        require(sys.argv[3] == '--reuse-fixture-report', 'Unexpected fixture option')
        prior_path = Path(sys.argv[4])
        require(prior_path.is_absolute() and prior_path.resolve() == prior_path and prior_path.is_file() and
                prior_path.stat().st_uid == 0 and not prior_path.stat().st_mode & 0o022, 'Trusted prior fixture report required')
        raw = prior_path.read_bytes()
        prior, prior_hash = json.loads(raw), hashlib.sha256(raw).hexdigest()
        require(prior.get('kind') == 'e024-real-systemd-controller-fixture' and prior.get('passed') is True and
                prior.get('fixtureIdentity', {}).get('created') is True, 'Prior successful fixture-created identity required')
    require(helper_path.is_absolute() and helper_path.resolve() == helper_path, 'Real helper path required')
    require(report_path.is_absolute() and not report_path.exists(), 'New absolute report path required')
    require(Path('/proc/1/comm').read_text().strip() == 'systemd', 'Real systemd PID 1 required')
    require(os.uname().machine == 'aarch64', 'Only the dedicated aarch64 test VM is intended')
    os_release = Path('/etc/os-release').read_text()
    require('ID=ubuntu' in os_release and 'VERSION_ID="24.04"' in os_release, 'Dedicated Ubuntu 24.04 test VM required')
    spec = importlib.util.spec_from_file_location('e024_helper_fixture', helper_path)
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    report = {'kind': 'e024-real-systemd-controller-fixture', 'environment': 'Ubuntu 24.04 aarch64 dedicated Colima VM',
              'applicationExecuted': False, 'nativeVPS': False, 'debian12Validated': False,
              'systemdPID1': True, 'capacityValidated': False, 'passed': False, 'tests': [], 'cleanupErrors': [],
              'stopDispatchGuardSubstitution': 'Only check_machine is replaced for stop-action tests after verifying that the actual guard refuses this VM.'}
    base_created = False
    created_user = False
    child = None
    markers = {}
    log_path = report_path.with_suffix('.service-output.txt')

    def test(name, fn):
        started = time.monotonic()
        try:
            result = fn()
        except BaseException as error:
            report['tests'].append({'name': name, 'passed': False, 'error': str(error)})
            raise
        report['tests'].append({'name': name, 'passed': True, 'durationMs': round((time.monotonic() - started) * 1000), 'result': result})

    def await_state(unit, active):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            state = helper.systemctl_show(unit)
            if state['ActiveState'] == active or (active == 'inactive' and state['LoadState'] == 'not-found'):
                return state
            time.sleep(0.1)
        raise RuntimeError('Unit state timeout: ' + unit)

    def stop_dispatch():
        old_argv, old_guard = sys.argv, helper.check_machine
        try:
            sys.argv = ['vps.py', 'stop']
            # The production guard remains verified as rejecting this VM. This
            # substitution isolates only the subsequent marker/stop control flow.
            helper.check_machine = lambda: require(os.geteuid() == 0 and Path('/proc/1/comm').read_text().strip() == 'systemd', 'Fixture environment changed')
            with contextlib.redirect_stdout(io.StringIO()) as output:
                helper.main()
            return json.loads(output.getvalue())
        finally:
            sys.argv, helper.check_machine = old_argv, old_guard

    try:
        def guard():
            try:
                helper.check_machine()
            except RuntimeError as error:
                require('Debian 12 amd64 required' in str(error), 'Unexpected platform guard error')
                return {'rejected': str(error)}
            raise RuntimeError('Production guard incorrectly accepted Ubuntu/aarch64')
        test('production-machine-guard-refuses-this-nontarget-VM', guard)
        for phase in helper.PHASES:
            state = helper.systemctl_show(helper.unit_name(phase))
            require(state['LoadState'] == 'not-found', 'Existing E024 unit refused: ' + phase)
        test('missing-unit-state-is-complete-and-not-active', lambda: helper.systemctl_show(helper.unit_name('run')))
        require(not helper.BASE.exists() and not helper.BASE.is_symlink(), 'Existing fixture base refused')
        try:
            previous_account = pwd.getpwnam(helper.ACCOUNT)
        except KeyError:
            subprocess.run(['/usr/sbin/useradd', '--system', '--user-group', '--home-dir', str(helper.BASE),
                            '--shell', '/usr/sbin/nologin', helper.ACCOUNT], check=True)
            created_user = True
        else:
            identity = prior.get('fixtureIdentity', {}) if prior else {}
            require(identity.get('user') == helper.ACCOUNT and identity.get('uid') == previous_account.pw_uid > 0 and
                    identity.get('gid') == previous_account.pw_gid > 0 and previous_account.pw_dir == str(helper.BASE) and
                    previous_account.pw_shell == '/usr/sbin/nologin', 'Existing account refused; prior fixture identity does not match')
            for status_path in Path('/proc').glob('[0-9]*/status'):
                try:
                    status = status_path.read_text()
                except FileNotFoundError:
                    continue
                uid_rows = re.findall(r'^Uid:\s+([0-9 \t]+)$', status, re.M)
                require(len(uid_rows) == 1, 'Process ownership evidence unavailable')
                require(previous_account.pw_uid not in map(int, uid_rows[0].split()), 'Existing fixture account has live processes; reuse refused')
            report['fixtureIdentityReuse'] = {'priorReportSha256': prior_hash, 'inactiveIdentityMatched': True}
        account = helper.identity()
        helper.BASE.mkdir(mode=0o700)
        base_created = True
        os.chown(helper.BASE, account.pw_uid, account.pw_gid)
        report['fixtureIdentity'] = {'user': helper.ACCOUNT, 'uid': account.pw_uid, 'gid': account.pw_gid, 'created': created_user}
        unit = helper.unit_name('run')
        marker = 'Mily E024 watched ' + uuid.uuid4().hex
        with log_path.open('x') as log:
            markers[unit] = marker
            child = subprocess.Popen(helper.run_args('run', ['/usr/bin/sleep', '120'], account.pw_uid, account.pw_gid, marker), stdout=log, stderr=log)
            def controls():
                state = await_state(unit, 'active')
                require(state['Description'] == marker and state['Transient'] == 'yes', 'Unexpected unit owner')
                group = helper.group_sample(unit, state['ControlGroup'])
                require(group['limitsVerified'] and group['events']['oom'] == 0 and group['events']['oom_kill'] == 0, 'Unhealthy fixture group')
                deadline = time.monotonic() + 10
                while True:
                    state = helper.systemctl_show(unit)
                    require(state['ActiveState'] == 'active' and state['Description'] == marker, 'Fixture stopped during process memory check')
                    pid = int(state['MainPID'])
                    require(pid > 0, 'Real fixture MainPID required')
                    proc = Path('/proc') / str(pid)
                    if (proc / 'exe').resolve() == Path('/usr/bin/sleep').resolve():
                        break
                    require(time.monotonic() < deadline, 'Fixed memory wrapper did not exec sleep')
                    time.sleep(0.05)
                status = (proc / 'status').read_text()
                uid_rows = re.findall(r'^Uid:\s+([0-9 \t]+)$', status, re.M)
                thp_rows = re.findall(r'^THP_enabled:\s+([01])$', status, re.M)
                require(len(uid_rows) == 1 and len(thp_rows) == 1, 'Process UID or THP status unavailable')
                uids = list(map(int, uid_rows[0].split()))
                require(len(uids) == 4 and all(uid == account.pw_uid > 0 for uid in uids), 'Sleep must remain the dedicated non-root identity')
                require(thp_rows == ['0'], 'THP must remain disabled after wrapper exec')
                require(helper.systemctl_show(unit)['MainPID'] == str(pid), 'Fixture MainPID changed during observation')
                return {'state': state, 'group': group, 'process': {'pid': pid, 'executable': '/usr/bin/sleep', 'uids': uids, 'THP_enabled': 0}}
            test('real-run-args-apply-all-five-cgroup-limits', controls)
            def active_refusal():
                try:
                    helper.ensure_inactive(unit)
                except RuntimeError as error:
                    require('already active' in str(error), 'Unexpected active-unit refusal')
                    return {'refused': str(error)}
                raise RuntimeError('Active unit was accepted for replacement')
            test('active-owned-unit-cannot-be-overwritten', active_refusal)
            test('stop-dispatch-stops-only-owned-transient-unit', stop_dispatch)
            await_state(unit, 'inactive')
            child.wait(timeout=25)
            child = None
            deadline = time.monotonic() + 10
            while helper.systemctl_show(unit)['LoadState'] != 'not-found' and time.monotonic() < deadline:
                time.sleep(0.1)
            require(helper.systemctl_show(unit)['LoadState'] == 'not-found', 'Stopped transient fixture did not unload')
            foreign = 'E024 fixture foreign ' + uuid.uuid4().hex
            markers[unit] = foreign
            args = helper.run_args('run', ['/usr/bin/sleep', '120'], account.pw_uid, account.pw_gid, marker)
            args = ['--description=' + foreign if arg.startswith('--description=') else arg for arg in args]
            child = subprocess.Popen(args, stdout=log, stderr=log)
            await_state(unit, 'active')
            def foreign_refusal():
                for action in (lambda: helper.ensure_inactive(unit), stop_dispatch):
                    try:
                        action()
                    except RuntimeError as error:
                        require('not owned by this helper' in str(error), 'Unexpected foreign-unit refusal')
                    else:
                        raise RuntimeError('Foreign-marker unit accepted by helper')
                state = helper.systemctl_show(unit)
                require(state['ActiveState'] == 'active' and state['Description'] == foreign, 'Foreign-marker unit was disturbed')
                return {'stillActive': True, 'markerMatchedFixture': True}
            test('foreign-marker-unit-is-neither-replaced-nor-stopped', foreign_refusal)
        report['passed'] = True
    except BaseException as error:
        report['error'] = str(error)
    finally:
        for unit, marker in markers.items():
            try:
                state = helper.systemctl_show(unit)
                if state['LoadState'] != 'not-found':
                    require(state['Transient'] == 'yes' and state['Description'] == marker, 'Cleanup refuses changed unit ownership')
                    helper.stop_unit(unit)
                    await_state(unit, 'inactive')
            except Exception as error:
                report['cleanupErrors'].append(str(error))
        if child is not None:
            try:
                child.wait(timeout=25)
            except Exception as error:
                report['cleanupErrors'].append(str(error))
        if base_created:
            try:
                helper.BASE.rmdir()
            except Exception as error:
                report['cleanupErrors'].append(str(error))
        report['fixtureUserRetained'] = created_user or bool(report.get('fixtureIdentityReuse'))
        report['passed'] = bool(report['passed'] and not report['cleanupErrors'])
        with report_path.open('x') as output:
            json.dump(report, output, indent=2)
            output.write('\n')
        os.chmod(report_path, 0o600)
        os.chmod(log_path, 0o600) if log_path.exists() else None
        print(json.dumps({'passed': report['passed'], 'tests': len(report['tests']), 'report': str(report_path), 'error': report.get('error'), 'cleanupErrors': report['cleanupErrors']}))
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
