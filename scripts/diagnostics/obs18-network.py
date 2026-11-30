#!/usr/bin/env python3
"""Dedicated disposable Android emulator only. No product changes, no Internet probe."""
import hashlib, json, os, pathlib, re, secrets, socketserver, subprocess, threading, time

CANDIDATE = 'e0fde8e2a5f0ccc15f38c7091471e17106bef50d'
RULE = ['!', '-o', 'lo', '-j', 'DROP']
RULE_TEXT = '-A OUTPUT ! -o lo -j DROP'
TOOLS = ('iptables', 'ip6tables')
OUT = pathlib.Path('obs18-evidence')

def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)

def run(*args, timeout=30, check=True):
    return subprocess.run(args, text=True, capture_output=True, timeout=timeout, check=check)

def adb(*args, **kw):
    return run('adb', *args, **kw).stdout.strip()

def shell(*args):
    return adb('shell', *args)

def firewall(tool, *args):
    # adb shell concatenates arguments: quote each argument for the guest shell.
    import shlex
    return adb('shell', shlex.join([tool, '-w', '5', *args]))

def rules(tool):
    return [line for line in firewall(tool, '-S', 'OUTPUT').splitlines() if line.startswith('-A OUTPUT ')]

def guarded(tool):
    current = rules(tool)
    return bool(current and current[0] == RULE_TEXT and current.count(RULE_TEXT) == 1)

def counter(tool):
    output = firewall(tool, '-L', 'OUTPUT', '-n', '-v', '-x', '--line-numbers')
    rows = [line.split() for line in output.splitlines() if re.match(r'^\s*1\s+\d+\s+\d+\s+DROP\s', line)]
    require(len(rows) == 1 and guarded(tool), 'FIREWALL_COUNTER_UNVERIFIED_' + tool)
    return int(rows[0][1])

class Canary(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    def __init__(self):
        super().__init__(('127.0.0.1', 0), Handler)
        self.hits = set()
        self.lock = threading.Lock()

class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(4)
        value = self.rfile.readline(128).strip()
        with self.server.lock:
            self.server.hits.add(value)
        self.wfile.write(value + b'\n')
        self.wfile.flush()

def canary(server, expected):
    token = secrets.token_hex(16)
    cmd = f"(printf '%s\\n' {token}; sleep 1) | toybox nc -w 3 10.0.2.2 {server.server_address[1]}"
    try:
        result = run('adb', 'shell', cmd, timeout=12, check=False)
        reply = result.returncode == 0 and token in result.stdout.splitlines()
    except subprocess.TimeoutExpired:
        reply = False
    with server.lock:
        hit = token.encode() in server.hits
    require((reply and hit) if expected else (not reply and not hit), 'CANARY_EXPECTATION_FAILED')
    return True

def identity():
    return {'serial': adb('get-serialno'), 'bootId': shell('cat','/proc/sys/kernel/random/boot_id'),
            'api': int(shell('getprop','ro.build.version.sdk'))}

def validate_startup(report, candidate, api):
    expected = {'candidate': candidate, 'api': api, 'mode': 'startup-only', 'trial': 1,
                'syntheticOnly': True, 'productionRelease': False, 'fullF2Qualified': False,
                'setupHome': True, 'coldAuthenticatedHome': True, 'forcedStop': True, 'absenceSamples': 2}
    for key, value in expected.items():
        require(type(report.get(key)) is type(value) and report.get(key) == value, 'STARTUP_EVIDENCE_' + key)

def main():
    OUT.mkdir(exist_ok=True)
    report = {'schemaVersion': 1, 'candidate': CANDIDATE, 'controlCommit': os.environ['GITHUB_SHA'],
              'runId': os.environ['GITHUB_RUN_ID'], 'runAttempt': os.environ['GITHUB_RUN_ATTEMPT'],
              'api': int(os.environ['AP02_API']), 'scope': 'disposable-emulator-guest-IP-egress',
              'syntheticOnly': True, 'productionRelease': False, 'status': 'FAIL',
              'fullF2Qualified': False, 'ipv6PositiveCanary': False}
    installed = []
    server = None
    try:
        require(run('git','rev-parse','HEAD').stdout.strip() == CANDIDATE, 'WRONG_CANDIDATE')
        require(report['api'] in (32,36), 'WRONG_API')
        require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('GITHUB_REF') == 'refs/heads/qa/obs18-network-isolation', 'WRONG_LAB')
        require(adb('get-serialno').startswith('emulator-'), 'NOT_EMULATOR')
        require(shell('getprop','ro.kernel.qemu') == '1', 'NOT_QEMU')
        adb('root'); adb('wait-for-device', timeout=60)
        require(shell('id','-u') == '0', 'ROOT_UNAVAILABLE')
        original = identity()
        require(original['api'] == report['api'] and bool(original['bootId']), 'IDENTITY_MISMATCH')
        report['session'] = original
        apk = pathlib.Path(os.environ['AP02_LAB_APK'])
        report['apkSha256'] = hashlib.sha256(apk.read_bytes()).hexdigest()
        for tool in TOOLS:
            require(RULE_TEXT not in rules(tool), 'PREEXISTING_GUARD_' + tool)
        server = Canary(); threading.Thread(target=server.serve_forever, daemon=True).start()
        report['positiveBefore'] = canary(server, True)
        for tool in TOOLS:
            # Register cleanup before issuing the mutation, even if acknowledgement fails.
            installed.append(tool)
            firewall(tool, '-I', 'OUTPUT', '1', *RULE)
            require(guarded(tool), 'GUARD_NOT_FIRST_' + tool)
        report['guardBefore'] = {tool: guarded(tool) for tool in TOOLS}
        before = counter('iptables')
        report['negativeBefore'] = canary(server, False)
        report['ipv4DropCounterBeforeFlow'] = counter('iptables') - before
        require(report['ipv4DropCounterBeforeFlow'] > 0, 'NO_IPV4_DROP_BEFORE_FLOW')
        # Reuse the qualified startup-only journey: actual professional vault, cold process restart, authenticated Home.
        # This is not a repeat of full F2 and does not count as a new F2 PASS.
        # Sample the kernel's first OUTPUT rule throughout the journey. Any lost guard
        # aborts the synthetic flow; the positive/negative controls bracket it.
        with subprocess.Popen(['node','scripts/diagnostics/ap02-native-device-v7.mjs'],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
            samples = 0
            deadline = time.monotonic() + 900
            try:
                while process.poll() is None:
                    require(time.monotonic() < deadline, 'STARTUP_DEADLINE')
                    require(all(guarded(tool) for tool in TOOLS), 'GUARD_LOST_DURING_FLOW')
                    samples += 1
                    time.sleep(2)
                require(process.returncode == 0 and samples > 0, 'STARTUP_FLOW_FAILED')
            finally:
                if process.poll() is None:
                    process.kill(); process.wait(timeout=10)
        report['guardSamplesDuringFlow'] = samples
        startup = json.loads(pathlib.Path('ap02-device-evidence/startup.json').read_text())
        validate_startup(startup, CANDIDATE, report['api'])
        report['startup'] = startup
        require(identity() == original, 'SESSION_CHANGED')
        report['guardAfter'] = {tool: guarded(tool) for tool in TOOLS}
        require(all(report['guardAfter'].values()), 'GUARD_CHANGED')
        before = counter('iptables')
        report['negativeAfter'] = canary(server, False)
        report['ipv4DropCounterAfterFlow'] = counter('iptables') - before
        require(report['ipv4DropCounterAfterFlow'] > 0, 'NO_IPV4_DROP_AFTER_FLOW')
        report['status'] = 'PASS'
    except Exception as exc:
        report['failure'] = type(exc).__name__ + ':' + (str(exc) if isinstance(exc, RuntimeError) else 'COMMAND_OR_EVIDENCE_FAILED')
    finally:
        cleanup = True
        for tool in reversed(installed):
            try:
                if RULE_TEXT in rules(tool):
                    firewall(tool, '-D', 'OUTPUT', *RULE)
                require(RULE_TEXT not in rules(tool), 'GUARD_NOT_REMOVED')
            except Exception:
                cleanup = False
        report['cleanup'] = cleanup
        if report['status'] == 'PASS' and cleanup:
            try:
                report['positiveAfterCleanup'] = canary(server, True)
                require(identity() == report['session'], 'SESSION_CHANGED_AFTER_CLEANUP')
            except Exception:
                report['status'] = 'FAIL'; report['failure'] = 'POST_CLEANUP_CONTROL_FAILED'
        if not cleanup:
            report['status'] = 'FAIL'; report['failure'] = 'CLEANUP_FAILED'
        if server:
            server.shutdown(); server.server_close()
        (OUT/'network-attestation.json').write_text(json.dumps(report,indent=2)+'\n')
    print('OBS18_NETWORK_' + report['status'], report['api'])
    return 0 if report['status'] == 'PASS' else 1

if __name__ == '__main__':
    raise SystemExit(main())
