#!/usr/bin/env python3
"""Renew due WDA profiles once, then exit; resume an unfinished renewal safely."""

import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import os
import plistlib
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import threading
import uuid
import zipfile

from worker import (Worker, RenewalError, date, private_json, require, save_json,
                    scheduled_platform_version, wda_status)


UTC = dt.timezone.utc


def now():
    return dt.datetime.now(UTC)


def iso(value):
    return value.astimezone(UTC).isoformat(timespec='seconds').replace('+00:00', 'Z')


def absolute_path(value):
    require(isinstance(value, str) and value and '\x00' not in value, 'invalid_private_path')
    path = Path(value)
    require(path.is_absolute() and '..' not in path.parts, 'invalid_private_path')
    require(all(not part.is_symlink() for part in (path, *path.parents)), 'unsafe_private_path')
    return path


def private_file(value, maximum=2 * 1024 * 1024):
    path = absolute_path(str(value))
    require(path.is_file() and stat.S_IMODE(path.stat().st_mode) == 0o600 and
            path.stat().st_uid == os.getuid() and
            (maximum is None or path.stat().st_size < maximum),
            'private_file_required')
    return path


def read_private(value):
    return private_json(private_file(value))


def private_directory(value):
    path = absolute_path(str(value))
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    require(path.is_dir() and stat.S_IMODE(path.stat().st_mode) == 0o700 and
            path.stat().st_uid == os.getuid(), 'private_directory_required')
    return path


def validate_config(config):
    required = {'version', 'stateDirectory', 'signerConfigPath', 'workerConfigPath'}
    optional = {'renewBeforeHours'}
    require(isinstance(config, dict) and required <= config.keys() and
            config.keys() <= required | optional, 'invalid_renewal_config')
    require(type(config['version']) is int and config['version'] == 1, 'config_version')
    threshold = config.get('renewBeforeHours', 48)
    require(type(threshold) is int and 48 <= threshold <= 120, 'invalid_renewal_threshold')
    state = absolute_path(config['stateDirectory'])
    if state.exists():
        require(state.is_dir() and stat.S_IMODE(state.stat().st_mode) == 0o700 and
                state.stat().st_uid == os.getuid(), 'private_directory_required')
    for key in ('signerConfigPath', 'workerConfigPath'):
        require(isinstance(read_private(config[key]), dict), 'invalid_nested_config')
    return dict(config)


def error_code(error):
    # Exceptions from external tools or malformed input must not leak identities.
    if isinstance(error, RenewalError) and re.fullmatch(r'[a-z][a-z0-9_]{0,80}', str(error)):
        return str(error)
    return 'operation_failed'


def manifest_for_target(manifest, target):
    require(isinstance(manifest, dict) and type(manifest.get('version')) is int and
            manifest['version'] == 1 and manifest.get('bundleId') == target['bundleId'] and
            isinstance(manifest.get('deviceUDIDs'), list) and
            target['serial'] in manifest['deviceUDIDs'], 'artifact_manifest_invalid')
    date(manifest.get('expiresAt'))
    return manifest


def current_artifact(state, target, previous_expiry, minimum):
    path = state.get('manifestPath')
    if not path:
        return None
    try:
        manifest = manifest_for_target(read_private(path), target)
        if date(manifest['expiresAt']) <= now() + dt.timedelta(hours=minimum) or \
                date(manifest['expiresAt']) <= date(previous_expiry) + dt.timedelta(hours=24):
            return None
        archive = absolute_path(manifest['archivePath'])
        # A missing/corrupt cache may be replaced; a pending operation may not.
        require(archive.is_file() and not archive.is_symlink() and
                archive.stat().st_mode & 0o077 == 0 and
                0 < archive.stat().st_size < 128 * 1024 * 1024 and
                hashlib.sha256(archive.read_bytes()).hexdigest() == manifest['archiveSha256'],
                'artifact_cache_invalid')
        return manifest
    except (RenewalError, OSError, ValueError, TypeError, KeyError):
        return None


def signing(config, state, state_dir):
    signer = read_private(config['signerConfigPath'])
    if state.get('currentProfilePath'):
        private_file(state['currentProfilePath'])
        signer['previousProfilePath'] = state['currentProfilePath']
        signer['previousExpiresAt'] = state['currentProfileExpiresAt']
    invocation = state_dir / 'signer-invocation.json'
    save_json(invocation, signer)
    try:
        result = subprocess.run([sys.executable, str(Path(__file__).with_name('sign.py')),
            '--config', str(invocation)], capture_output=True, text=True,
            timeout=2 * signer.get('buildTimeoutSeconds', 900) + 600)
    except subprocess.TimeoutExpired:
        raise RenewalError('signer_timeout') from None
    try:
        response = json.loads(result.stdout)
    except (ValueError, TypeError):
        raise RenewalError('signer_response_invalid') from None
    require(isinstance(response, dict), 'signer_response_invalid')
    if result.returncode != 0 or response.get('status') != 'signed':
        reason = response.get('reason', 'failed')
        raise RenewalError('signer_' + reason if isinstance(reason, str) and
                           re.fullmatch(r'[a-z][a-z0-9_]{0,60}', reason) else 'signer_failed')
    manifest = read_private(response.get('manifestPath', ''))
    require(isinstance(manifest, dict), 'signer_response_invalid')
    state['manifestPath'] = response['manifestPath']
    save_json(state_dir / 'service-state.json', state)
    return manifest


def retain_profile(state, manifest, state_dir):
    profile_uuid = manifest.get('profileUUID', '')
    require(isinstance(profile_uuid, str) and re.fullmatch(
        r'[A-Fa-f0-9]{8}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{4}-[A-Fa-f0-9]{12}', profile_uuid),
        'invalid_profile_uuid')
    if state.get('currentProfileExpiresAt') and date(state['currentProfileExpiresAt']) > date(manifest['expiresAt']):
        private_file(state['currentProfilePath'])
        return
    # Worker installs the verified ZIP, so its embedded profile is authoritative.
    # The adjacent appPath is only a signing output and may have changed since.
    archive = absolute_path(manifest['archivePath'])
    require(archive.is_file() and stat.S_IMODE(archive.stat().st_mode) == 0o600 and
            archive.stat().st_uid == os.getuid() and 0 < archive.stat().st_size < 128 * 1024 * 1024,
            'accepted_archive_invalid')
    require(hashlib.sha256(archive.read_bytes()).hexdigest() == manifest['archiveSha256'],
            'accepted_archive_hash_mismatch')
    with zipfile.ZipFile(archive) as bundle:
        entries = [entry for entry in bundle.infolist() if entry.filename ==
                   'WebDriverAgentRunner-Runner.app/embedded.mobileprovision']
        require(len(entries) == 1 and 0 < entries[0].file_size < 2 * 1024 * 1024 and
                not entries[0].flag_bits & 1 and
                stat.S_IFMT(entries[0].external_attr >> 16) in (0, stat.S_IFREG),
                'accepted_profile_invalid')
        content = bundle.read(entries[0])
    destination = state_dir / ('current-' + profile_uuid + '-' + hashlib.sha256(content).hexdigest()[:16] + '.mobileprovision')
    if destination.exists() or destination.is_symlink():
        require(private_file(destination).read_bytes() == content, 'accepted_profile_conflict')
    else:
        temporary = destination.with_name(destination.name + '.' + uuid.uuid4().hex + '.tmp')
        try:
            with temporary.open('xb') as output:
                os.fchmod(output.fileno(), 0o600)
                output.write(content)
                output.flush()
                os.fsync(output.fileno())
            temporary.replace(destination)
            descriptor = os.open(state_dir, os.O_RDONLY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
        finally:
            temporary.unlink(missing_ok=True)
    state.update(currentProfilePath=str(destination), currentProfileExpiresAt=manifest['expiresAt'])


def prune_artifacts(config, state, workers):
    """Bound published builds; preserve pending builds and active worker journals."""
    signer = read_private(config['signerConfigPath'])
    if 'artifactDirectory' not in signer:
        return
    root = absolute_path(signer['artifactDirectory'])
    if not root.exists():
        return
    private_directory(root)
    protected_paths = {state.get('manifestPath'), *state.get('pending', {}).values(),
                       *state.get('accepted', {}).values()}
    protected_hashes = set()
    worker_state = absolute_path(workers['stateDirectory'])
    for target in workers['devices']:
        journal = worker_state / (target['serial'] + '.json')
        if journal.exists() or journal.is_symlink():
            record = read_private(journal)
            if not record.get('completed'):
                protected_hashes.add(record.get('archiveSha256'))
    published = []
    for directory in root.iterdir():
        if directory.is_symlink() or not directory.is_dir() or not re.fullmatch(
                r'\d{8}T\d{6}Z-[a-f0-9]{8}', directory.name):
            continue
        path = directory / 'manifest.json'
        if not path.exists():
            continue
        try:
            manifest = read_private(path)
            require(manifest.get('appPath') == str(directory / 'WebDriverAgentRunner-Runner.app') and
                    manifest.get('archivePath') == str(directory / 'WebDriverAgentRunner-Runner.app.zip'),
                    'artifact_layout_invalid')
        except (RenewalError, OSError, ValueError, TypeError):
            continue
        published.append((directory, path, manifest.get('archiveSha256')))
    published.sort(key=lambda item: item[0].name, reverse=True)
    for directory, path, archive_hash in published[3:]:
        if str(path) not in protected_paths and archive_hash not in protected_hashes:
            shutil.rmtree(directory)


def record_error(status, error, pending=False):
    code = error_code(error)
    if not pending and code in ('device_missing', 'device_not_ready'):
        status['offline'] += 1
    elif not pending and code in ('device_not_free', 'device_in_maintenance', 'grid_target_busy',
                                   'maintenance_conflict'):
        status['busy'] += 1
    else:
        status['failed'] += 1
        status['errors'].append(code)


def due_device(worker, threshold, status, scheduled, allow_expired):
    device = worker.device()
    profile = wda_status(device)
    expiry = profile.get('expiresAt')
    expired_recovery = (allow_expired and profile.get('profile') == 'expired'
                        and expiry and date(expiry) <= now())
    if device.get('present') is not True or not expiry or (scheduled and device.get('status') != 3) or \
            (device.get('ready') is not True and not expired_recovery):
        status['offline'] += 1
        return None
    if scheduled and device.get('maintenance'):
        status['busy'] += 1
        return None
    checked = now()
    if date(expiry) > checked + dt.timedelta(hours=threshold):
        status['notDue'] += 1
        return None
    if scheduled:
        scheduled_platform_version(device, checked)
    # Manual runs can drain automation. An unattended run waits for an idle phone.
    occupied = device.get('owner') or device.get('using') or device.get('claimed')
    if scheduled:
        occupied = occupied or device.get('usage') or device.get('automationLeaseId')
    if occupied and (scheduled or device.get('usage') != 'automation'):
        status['busy'] += 1
        return None
    return device


def scheduled_targets(workers, worker_factory, threshold, pending, status, stop_event):
    # A config edit must not silently strand a pending drain or admit another device.
    devices = workers['devices']
    serials = [device.get('serial') for device in devices if isinstance(device, dict)]
    require(len(serials) == len(devices) and all(isinstance(s, str) and s for s in serials)
            and len(set(serials)) == len(serials), 'invalid_worker_devices')
    require(pending.keys() <= set(serials), 'pending_device_missing')
    if pending:
        status['deferred'] = len(devices) - len(pending)
        return [(target, None, None) for target in devices if target['serial'] in pending]

    # Read each expiry once, then try the most urgent idle phone first. The
    # worker checks live ownership, profile and Grid again after signing.
    candidates = []
    for target in devices:
        if stop_event is not None and stop_event.is_set():
            record_error(status, RenewalError('renewal_interrupted'))
            return []
        try:
            worker = worker_factory(workers, target, workers['stateDirectory'])
            device = due_device(worker, threshold, status, scheduled=True, allow_expired=False)
            if device is not None:
                candidates.append((target, worker, device))
        except Exception as error:
            record_error(status, error)
    return sorted(candidates, key=lambda item: date(wda_status(item[2])['expiresAt']))


def run_pending(worker, manifest, serial, state, state_file, scheduled, stop_event, errors):
    # Older pending entries have no scheduling metadata. Preserve their original
    # conservative recovery rules, including when a manual run resumes them.
    attempt = state.get('scheduled', {}).get(serial)
    if not scheduled and attempt is None:
        return worker.run(manifest)

    def bind(operation_id):
        attempt['operationId'] = operation_id
        save_json(state_file, state)

    def unbind():
        # A crash after journal removal must leave a retryable preparation,
        # never a pending reference to a journal that no longer exists.
        del attempt['operationId']
        save_json(state_file, state)

    try:
        return worker.run(manifest, scheduled=scheduled, stop_event=stop_event,
                          expected_expiry=attempt['previousExpiresAt'] if attempt else None,
                          expected_operation_id=attempt.get('operationId') if attempt else None,
                          on_prepared=bind if attempt and 'operationId' not in attempt else None)
    except Exception:
        # A crash can also precede prepare(). Confirm the unused slot under
        # the worker lock before allowing the scheduler to move on.
        preparing = attempt is not None and 'operationId' not in attempt
        discarded = worker.discard_unstarted(
            manifest, fresh=preparing, before_remove=unbind if attempt and 'operationId' in attempt else None)
        if discarded is None:
            # Preserve the original failure and count the phone only once.
            errors.append('discard_unstarted_failed')
        elif discarded:
            del state['pending'][serial]
            state.get('scheduled', {}).pop(serial, None)
            save_json(state_file, state)
        raise


def _cycle(config, worker_factory=Worker, signer=signing, stop_event=None, scheduled=False):
    config = validate_config(config)
    state_dir = private_directory(config['stateDirectory'])
    # Keep the original filename so pending operations survive the manual-command migration.
    state_file = state_dir / 'service-state.json'
    state = read_private(state_file) if state_file.exists() or state_file.is_symlink() else {'pending': {}}
    require(isinstance(state, dict) and isinstance(state.get('pending'), dict) and
            isinstance(state.get('accepted', {}), dict) and
            all(isinstance(key, str) and isinstance(path, str) and path
                for key, path in state['pending'].items()) and
            all(state['pending'].get(key) == path for key, path in state.get('accepted', {}).items()),
            'renewal_state_invalid')
    attempts = state.get('scheduled', {})
    require(isinstance(attempts, dict) and attempts.keys() <= state['pending'].keys() and
            all(isinstance(item, dict) and isinstance(item.get('previousExpiresAt'), str) and
                ('operationId' not in item or (isinstance(item['operationId'], str) and item['operationId']))
                for item in attempts.values()), 'renewal_state_invalid')
    workers = read_private(config['workerConfigPath'])
    require(isinstance(workers.get('devices'), list) and workers['devices'], 'invalid_worker_devices')
    minimum = workers.get('minValidityHours', 48)
    require(type(minimum) is int and 48 <= minimum <= 168, 'invalid_minimum_validity')
    status = {'checkedAt': iso(now()), 'renewed': 0, 'notDue': 0, 'offline': 0, 'busy': 0,
              'failed': 0, 'errors': []}
    threshold = config.get('renewBeforeHours', 48)
    attempted = False
    signing_attempted = False
    fallback_path = state.get('manifestPath')
    if scheduled:
        workers = dict(workers, allowExpiredWdaRecovery=False)
        status['deferred'] = 0
        targets = scheduled_targets(workers, worker_factory, threshold, state['pending'], status, stop_event)
    else:
        targets = [(target, None, None) for target in workers['devices']]
    for index, (target, worker, device) in enumerate(targets):
        if scheduled and attempted:
            status['deferred'] += len(targets) - index
            break
        if stop_event is not None and stop_event.is_set():
            record_error(status, RenewalError('renewal_interrupted'))
            break
        serial = None
        try:
            require(isinstance(target, dict), 'invalid_target')
            require(isinstance(target.get('serial'), str) and target['serial'], 'invalid_target')
            serial = target['serial']
            pending = state['pending'].get(serial)
            if pending:
                attempted = True
                manifest = manifest_for_target(read_private(pending), target)
            else:
                if scheduled:
                    worker.assert_grid_free(platform_version=device['version'])
                else:
                    worker = worker_factory(workers, target, workers['stateDirectory'])
                    device = due_device(worker, threshold, status, scheduled=False,
                                        allow_expired=workers.get('allowExpiredWdaRecovery') is True)
                    if device is None:
                        continue
                expiry = wda_status(device)['expiresAt']
                manifest = current_artifact(state, target, expiry, minimum)
                if manifest is None and scheduled and signing_attempted:
                    # Signing and maintenance have separate limits. A failed build
                    # or changed UDID list must not block other eligible phones.
                    if fallback_path and fallback_path != state.get('manifestPath'):
                        manifest = current_artifact({'manifestPath': fallback_path}, target, expiry, minimum)
                        if manifest is not None:
                            state['manifestPath'], fallback_path = fallback_path, state.get('manifestPath')
                    if manifest is None:
                        status['deferred'] += 1
                        continue
                if manifest is None:
                    require(stop_event is None or not stop_event.is_set(), 'renewal_interrupted')
                    signing_attempted = True
                    manifest = manifest_for_target(signer(config, state, state_dir), target)
                # Xcode can run for minutes. Keep a completed build for the next
                # pass, but don't start maintenance after a shutdown request.
                require(stop_event is None or not stop_event.is_set(), 'renewal_interrupted')
                attempted = True
                state['pending'][serial] = state['manifestPath']
                if scheduled:
                    state.setdefault('scheduled', {})[serial] = {'previousExpiresAt': expiry}
                save_json(state_file, state)
            if state.get('accepted', {}).get(serial) != pending or not pending:
                worker = worker or worker_factory(workers, target, workers['stateDirectory'])
                try:
                    result = run_pending(worker, manifest, serial, state, state_file, scheduled,
                                         stop_event, status['errors'])
                except Exception:
                    attempted = serial in state['pending']
                    raise
                require(isinstance(result, dict) and result.get('status') == 'renewed', 'worker_not_completed')
                require('expiresAt' not in result or date(result['expiresAt']) == date(manifest['expiresAt']),
                        'worker_expiry_mismatch')
                state.setdefault('accepted', {})[serial] = state['pending'][serial]
                save_json(state_file, state)
            retain_profile(state, manifest, state_dir)
            del state['pending'][serial]
            state.get('accepted', {}).pop(serial, None)
            state.get('scheduled', {}).pop(serial, None)
            state['lastSuccessAt'] = iso(now())
            save_json(state_file, state)
            status['renewed'] += 1
        except Exception as error:
            record_error(status, error, pending=serial in state['pending'])
            if stop_event is not None and stop_event.is_set():
                break
    try:
        prune_artifacts(config, state, workers)
    except Exception as error:
        status['failed'] += 1
        status['errors'].append('artifact_retention_' + error_code(error))
    status['lastSuccessAt'] = state.get('lastSuccessAt')
    save_json(state_dir / 'status.json', status)
    return status


@contextlib.contextmanager
def operation_lock(state_dir):
    state_dir = private_directory(str(state_dir))
    path = absolute_path(str(state_dir / 'operation.lock'))
    if path.exists():
        private_file(path)
    with path.open('a') as lock:
        os.fchmod(lock.fileno(), 0o600)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RenewalError('renewal_active') from None
        yield


def failure_status(error):
    code = 'invalid_json' if isinstance(error, json.JSONDecodeError) else error_code(error)
    return {'checkedAt': iso(now()), 'failed': 1, 'errors': [code]}


def state_directory(config):
    require(isinstance(config, dict) and 'stateDirectory' in config, 'invalid_renewal_config')
    return private_directory(config['stateDirectory'])


def cycle(config, worker_factory=Worker, signer=signing, stop_event=None, scheduled=False, report_errors=False):
    # _cycle validates nested configuration. Keep failures under the same lock as successes.
    state_dir = state_directory(config)
    with operation_lock(state_dir):
        try:
            return _cycle(config, worker_factory, signer, stop_event, scheduled)
        except Exception as error:
            result = failure_status(error)
            save_json(state_dir / 'status.json', result)
            if report_errors:
                return result
            raise


def launch_agent(config_path):
    """Emit a user LaunchAgent. Only the operator can install or load it."""
    return plistlib.dumps({
        'Label': 'org.devicefarmer.stf.wda-renewal',
        'ProgramArguments': [sys.executable, '-B', '-E', '-s', str(Path(__file__).resolve()),
                             '--config', str(private_file(config_path)), '--scheduled'],
        'RunAtLoad': True,
        'StartCalendarInterval': {'Minute': 15},
        'ProcessType': 'Background',
        'Umask': 0o077,
    }).decode()


def notify_failure():
    # Keep phone identifiers and raw tool output out of Notification Center.
    if sys.platform == 'darwin':
        try:
            subprocess.run(['/usr/bin/osascript', '-e',
                            'display notification "Check the renewal status on this Mac." '
                            'with title "STF WDA renewal needs attention"'],
                           capture_output=True, timeout=10)
        except (OSError, subprocess.TimeoutExpired):
            pass


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--status', action='store_true', help='show the last completed result without connecting')
    mode.add_argument('--scheduled', action='store_true', help='resume pending work or renew at most one idle phone')
    mode.add_argument('--launch-agent', action='store_true', help='print a macOS LaunchAgent plist and exit')
    args = parser.parse_args()
    try:
        return execute(args)
    except Exception:
        if args.scheduled:
            notify_failure()
        raise


def config_failure(config_path, error=None, status_path=None, clear_obsolete=False):
    """Report early failures when the normal status file cannot be updated safely."""
    try:
        path = absolute_path(config_path)
        if not path.parent.is_dir():
            return None
        directory = private_directory(str(path.parent))
        marker = directory / ('.' + path.name + '.wda-error.json')
        if marker.exists() or marker.is_symlink():
            record = read_private(marker)
            # Never replace an unrelated file or expose arbitrary JSON through --status.
            if not isinstance(record, dict) or set(record) != {'wdaConfigError', 'checkedAt'}:
                return None
            code = error_code(RenewalError(record['wdaConfigError']))
            checked_at = iso(date(record['checkedAt']))
            if code != record['wdaConfigError'] or checked_at != record['checkedAt']:
                return None
            if error is None:
                if not status_path or not status_path.exists() or (
                        marker.stat().st_mtime_ns > private_file(status_path).stat().st_mtime_ns):
                    return {'checkedAt': checked_at, 'failed': 1, 'errors': [code]}
                if clear_obsolete:
                    marker.unlink()
        if error is not None:
            result = failure_status(error)
            save_json(marker, {'wdaConfigError': result['errors'][0], 'checkedAt': result['checkedAt']})
    except (OSError, ValueError, TypeError, RenewalError):
        # Without a trusted private directory, only the CLI error and notification are safe.
        return None


def execute(args):
    if args.launch_agent:
        validate_config(read_private(args.config))
        print(launch_agent(args.config), end='')
        return 0
    try:
        config = read_private(args.config)
        state_dir = state_directory(config)
    except Exception as error:
        if args.status:
            fallback = config_failure(args.config)
            if fallback:
                print(json.dumps(fallback))
                return 0
        else:
            config_failure(args.config, error=error)
        raise
    if args.status:
        status_path = state_dir / 'status.json'
        print(json.dumps(config_failure(args.config, status_path=status_path) or read_private(status_path)))
        return 0
    stop = threading.Event()
    # Finish a current device before honoring an interrupt; never start the next one.
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    try:
        result = cycle(config, stop_event=stop, scheduled=args.scheduled, report_errors=True)
    except Exception as error:
        # The operation lock or status file itself was unavailable. Never
        # overwrite status.json without the lock or mask an active run.
        result = failure_status(error)
        if result['errors'] != ['renewal_active']:
            config_failure(args.config, error=error)
    else:
        config_failure(args.config, status_path=state_dir / 'status.json', clear_obsolete=True)
    if args.scheduled and (result.get('failed') or result.get('offline')) and \
            result.get('errors') != ['renewal_active']:
        notify_failure()
    print(json.dumps(result), flush=True)
    return 1 if any(result.get(key, 0) for key in ('failed', 'offline', 'busy')) else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        print(json.dumps({'status': 'blocked', 'reason': error_code(error)}))
        sys.exit(1)
