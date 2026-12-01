#!/usr/bin/env python3
"""Dedicated disposable Android emulator only. No product changes, no Internet probe."""
import hashlib, json, os, pathlib, re, secrets, socket, socketserver, subprocess, threading, time

CANDIDATE = '8c28e74d7c2fbbcf1f156e0fe985af5cdc843f2c'
RULE = ['!', '-o', 'lo', '-j', 'DROP']
RULE_TEXT = '-A OUTPUT ! -o lo -j DROP'
TOOLS = ('iptables', 'ip6tables')
TARGET = '10.0.2.2'
TARGET6 = 'fec0::2'  # Private QEMU SLIRP candidate; only a real exchange can qualify it.

def target_rule(port, target=TARGET):
    return ['-d', target + ('/128' if ':' in target else '/32'), '-p', 'tcp', '-m', 'tcp', '--dport', str(port), '-j', 'DROP']

def target_text(port, target=TARGET):
    return '-A OUTPUT ' + ' '.join(target_rule(port, target))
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

def guarded(tool, port=None):
    current = rules(tool)
    expected = [target_text(port, TARGET if tool == 'iptables' else TARGET6), RULE_TEXT] if port is not None else [RULE_TEXT]
    return current[:len(expected)] == expected and all(current.count(rule) == 1 for rule in expected)

def counter(tool, port=None):
    output = firewall(tool, '-L', 'OUTPUT', '-n', '-v', '-x', '--line-numbers')
    rows = [line.split() for line in output.splitlines() if re.match(r'^\s*1\s+\d+\s+\d+\s+DROP\s', line)]
    require(len(rows) == 1 and guarded(tool, port), 'FIREWALL_COUNTER_UNVERIFIED_' + tool)
    return int(rows[0][1])

class Canary(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    def __init__(self, ipv6=False):
        self.address_family = socket.AF_INET6 if ipv6 else socket.AF_INET
        super().__init__(('::1' if ipv6 else '127.0.0.1', 0), Handler)
        self.hits = set()
        self.connections = 0
        self.lock = threading.Lock()

    def get_request(self):
        connection, address = super().get_request()
        with self.lock:
            self.connections += 1
        return connection, address

class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(4)
        try:
            value = self.rfile.readline(128).strip()
            if not re.fullmatch(rb'[0-9a-f]{32}', value):
                return
            with self.server.lock:
                self.server.hits.add(value)
            self.wfile.write(value + b'\n')
            self.wfile.flush()
        except (OSError, TimeoutError):
            return

def host_control(server):
    token = secrets.token_hex(16).encode()
    with socket.create_connection(server.server_address[:2], timeout=4) as connection:
        connection.settimeout(4)
        connection.sendall(token + b'\n')
        with connection.makefile('rb') as stream:
            reply = stream.readline(128).strip()
    with server.lock:
        hit = token in server.hits
    require(reply == token and hit, 'HOST_LISTENER_CONTROL_FAILED')
    return True

def text_output(value):
    return value.decode('utf-8', 'replace') if isinstance(value, bytes) else value or ''

def attempt_canary(server, target=TARGET):
    token = secrets.token_hex(16)
    # Hold the input open beyond the connect/read budgets; the guest must
    # complete a real bidirectional TCP exchange before EOF. Do not use adb reverse.
    cmd = ("printf 'OBS18_NC_START\\n'; "
           f"(printf '%s\\n' {token}; sleep 6) | toybox nc -w 4 -W 4 -q 2 {target} {server.server_address[1]}; "
           "rc=$?; printf '\\nOBS18_NC_EXIT:%s\\n' \"$rc\" ")
    with server.lock:
        initial = server.connections
    timed_out = False
    adb_exit = None
    try:
        result = run('adb', 'shell', '-T', cmd, timeout=18, check=False)
        stdout, stderr = text_output(result.stdout), text_output(result.stderr)
        adb_exit = result.returncode
    except subprocess.TimeoutExpired as exc:
        timed_out = True
        stdout, stderr = text_output(exc.stdout), text_output(exc.stderr)
    lines = stdout.splitlines()
    exit_matches = [re.fullmatch(r'OBS18_NC_EXIT:(\d+)', line) for line in lines]
    exits = [int(match.group(1)) for match in exit_matches if match]
    with server.lock:
        hit = token.encode() in server.hits
        connected = server.connections - initial
    combined = (stdout + '\n' + stderr).lower()
    unsupported = bool(re.search(r'unknown command|not found|unknown option|invalid option|bad option|unrecognized option|usage:', combined))
    remote_exit = exits[0] if len(exits) == 1 else None
    started = lines.count('OBS18_NC_START') == 1
    transport_ok = not timed_out and adb_exit == 0 and started and remote_exit is not None and not unsupported
    reply = token in lines
    if timed_out: category = 'ADB_TIMEOUT'
    elif adb_exit != 0 or not started: category = 'ADB_TRANSPORT_FAILED'
    elif unsupported: category = 'NC_UNSUPPORTED'
    elif remote_exit is None: category = 'NC_EXIT_UNOBSERVED'
    elif hit and reply: category = 'EXCHANGE_CONFIRMED'
    elif connected: category = 'HOST_TOKEN_OR_GUEST_ECHO_MISSING'
    elif re.search(r'connection refused', combined): category = 'TCP_REFUSED'
    elif re.search(r'network is unreachable|no route to host', combined): category = 'TCP_ROUTE_UNAVAILABLE'
    elif re.search(r'timed? out|timeout', combined): category = 'TCP_TIMEOUT'
    else: category = 'TCP_NOT_OBSERVED'
    return dict(category=category, transportOk=transport_ok, hostConnections=connected,
                hostReceived=hit, guestEcho=reply, guestExit=remote_exit,
                adbExit=adb_exit, timedOut=timed_out)

def canary(server, expected, report, stage, target=TARGET, verify=None):
    report.setdefault('canaryDiagnostics', {})[stage] = diagnostics = []
    # Positive controls outside isolation only. Negative controls are never retried here.
    limit = 3 if expected and stage in ('positiveBefore', 'positiveAfterCleanup') else 1
    for attempt in range(limit):
        if verify: verify()
        sample = attempt_canary(server, target)
        diagnostics.append(sample)
        if verify: verify()
        if expected:
            # The actual token exchange is decisive even if nc itself exits
            # non-zero after the peer closes. ADB must complete normally.
            valid = sample['transportOk'] and sample['hostConnections'] == 1 and sample['hostReceived'] and sample['guestEcho']
        else:
            valid = (sample['transportOk'] and sample['guestExit'] != 0 and sample['hostConnections'] == 0
                     and not sample['hostReceived'] and not sample['guestEcho'])
        if valid:
            return True
        if attempt + 1 < limit:
            if stage == 'positiveAfterCleanup':
                # OBS-41 API32: accepted TCP connection without a complete token exchange.
                # Retry only a known incomplete exchange or explicit unavailable route.
                partial = (sample['category'] == 'HOST_TOKEN_OR_GUEST_ECHO_MISSING'
                           and sample['hostConnections'] == 1 and not sample['guestEcho'])
                route = (sample['category'] == 'TCP_ROUTE_UNAVAILABLE' and sample['hostConnections'] == 0
                         and not sample['hostReceived'] and not sample['guestEcho'])
                require(sample['transportOk'] and sample['guestExit'] != 0 and (partial or route),
                        'CANARY_' + stage + '_' + sample['category'])
            time.sleep(2 * (attempt + 1))
    require(False, 'CANARY_' + stage + '_' + diagnostics[-1]['category'])

def blocked_probe(server, report, stage, tool, target=TARGET):
    """Retry only an explicit unavailable route with zero observed traffic.
    Every attempt is bracketed by the exact target rule counter and guard.
    Any observed exchange, transport error or unexplained zero count fails closed.
    """
    port = server.server_address[1]
    diagnostics = report.setdefault('canaryDiagnostics', {})[stage] = []
    for index in range(3):
        before = counter(tool, port)
        sample = attempt_canary(server, target)
        diagnostics.append(sample)
        delta = counter(tool, port) - before
        sample['targetDropDelta'] = delta
        valid = (sample['transportOk'] and sample['guestExit'] != 0 and sample['hostConnections'] == 0
                 and not sample['hostReceived'] and not sample['guestEcho'])
        require(valid and delta >= 0, 'BLOCKED_PROBE_' + stage + '_' + sample['category'])
        if delta > 0 and sample['category'] != 'TCP_ROUTE_UNAVAILABLE':
            return delta
        require(delta == 0 and sample['category'] == 'TCP_ROUTE_UNAVAILABLE', 'NO_TARGET_DROP_' + stage)
        if index < 2:
            time.sleep(2 * (index + 1))
    require(False, 'ROUTE_UNAVAILABLE_' + stage)


def prepare_ipv6(report):
    report['ipv6'] = {'status': 'NOT_QUALIFIED', 'target': TARGET6}
    evidence = report['ipv6']
    route = run('adb', 'shell', '-T', 'ip -6 route get ' + TARGET6, timeout=15, check=False)
    evidence['routeAvailable'] = route.returncode == 0 and bool(re.search(r'\bdev\s+(?!lo\b)\S+', route.stdout))
    if not evidence['routeAvailable']:
        evidence['reason'] = 'NO_NON_LOOPBACK_ROUTE_TO_PRIVATE_ALIAS'
        return None
    try:
        server = Canary(ipv6=True)
    except OSError:
        evidence['reason'] = 'HOST_IPV6_LISTENER_UNAVAILABLE'
        return None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        evidence['hostListenerBefore'] = host_control(server)
        evidence['positiveBefore'] = canary(server, True, evidence, 'positiveBefore', TARGET6)
        evidence['status'] = 'POSITIVE_CONFIRMED'
        report['ipv6PositiveCanary'] = True
        return server
    except (RuntimeError, OSError):
        evidence['reason'] = 'PRIVATE_ALIAS_EXCHANGE_NOT_ESTABLISHED'
        server.shutdown(); server.server_close()
        return None


def identity():
    return {'serial': adb('get-serialno'), 'bootId': shell('cat','/proc/sys/kernel/random/boot_id'),
            'api': int(shell('getprop','ro.build.version.sdk'))}

def require_ipv6(server):
    require(server is not None, 'IPV6_NOT_QUALIFIED')
    return server


def probe_readiness(api, root_required):
    require(adb('get-state') == 'device', 'ADB_NOT_READY')
    serial = adb('get-serialno')
    require(re.fullmatch(r'emulator-\d+', serial), 'NOT_EMULATOR')
    require(shell('getprop','ro.kernel.qemu') == '1', 'NOT_QEMU')
    require(shell('getprop','sys.boot_completed') == '1', 'BOOT_NOT_READY')
    if root_required:
        require(shell('id','-u') == '0', 'ROOT_NOT_READY')
    observed = identity()
    require(observed['serial'] == serial and observed['api'] == api and bool(observed['bootId']), 'IDENTITY_MISMATCH')
    return observed


def await_readiness(api, report, stage, expected=None):
    samples = report.setdefault('readiness', {})[stage] = []
    for index in range(6):
        try:
            observed = probe_readiness(api, stage == 'afterRoot')
            require(expected is None or observed == expected, 'SESSION_CHANGED')
            samples.append({'status':'READY','identity':observed})
            return observed
        except subprocess.CalledProcessError as exc:
            # Never include raw command output; record the classified failure and exit code.
            transient = bool(re.search(r'device offline|no devices/emulators found|device [\'"]?emulator-\d+[\'"]? not found|device not found|closed|transport error', text_output(exc.stderr).lower()))
            samples.append({'status':'TRANSIENT' if transient else 'FAIL','exitCode':exc.returncode,'reason':'ADB_UNAVAILABLE' if transient else 'COMMAND_FAILED'})
            if not transient: raise
        except subprocess.TimeoutExpired:
            samples.append({'status':'TRANSIENT','reason':'ADB_TIMEOUT'})
        except RuntimeError as exc:
            transient = str(exc) in ('ADB_NOT_READY','BOOT_NOT_READY','ROOT_NOT_READY')
            samples.append({'status':'TRANSIENT' if transient else 'FAIL','reason':str(exc)})
            if not transient: raise
        if index < 5: time.sleep(2 * (index + 1))
    require(False, 'READINESS_EXHAUSTED_' + stage)


def validate_startup(report, candidate, api):
    expected = {'candidate': candidate, 'api': api, 'mode': 'startup-only', 'trial': 1,
                'syntheticOnly': True, 'productionRelease': False, 'fullF2Qualified': False,
                'setupHome': True, 'coldAuthenticatedHome': True, 'forcedStop': True, 'absenceSamples': 2}
    for key, value in expected.items():
        require(type(report.get(key)) is type(value) and report.get(key) == value, 'STARTUP_EVIDENCE_' + key)

def main():
    OUT.mkdir(exist_ok=True)
    report = {'schemaVersion': 5, 'candidate': CANDIDATE, 'controlCommit': os.environ['GITHUB_SHA'],
              'runId': os.environ['GITHUB_RUN_ID'], 'runAttempt': os.environ['GITHUB_RUN_ATTEMPT'],
              'api': int(os.environ['AP02_API']), 'scope': 'disposable-emulator-guest-IP-egress',
              'syntheticOnly': True, 'productionRelease': False, 'status': 'FAIL',
              'fullF2Qualified': False, 'ipv6PositiveCanary': False}
    installed = []
    server = None
    server6 = None
    try:
        require(run('git','rev-parse','HEAD').stdout.strip() == CANDIDATE, 'WRONG_CANDIDATE')
        require(report['api'] in (32,36), 'WRONG_API')
        require(os.environ.get('GITHUB_ACTIONS') == 'true' and os.environ.get('GITHUB_REF') == 'refs/heads/qa/obs18-network-isolation', 'WRONG_LAB')
        report['stage'] = 'beforeRoot'
        before_root = await_readiness(report['api'], report, 'beforeRoot')
        report['stage'] = 'rootRequest'
        adb('root')  # Exactly one request, never retry a mutation with uncertain outcome.
        report['stage'] = 'afterRoot'
        original = await_readiness(report['api'], report, 'afterRoot', before_root)
        report['session'] = original
        report['stage'] = 'initialControls'
        apk = pathlib.Path(os.environ['AP02_LAB_APK'])
        report['apkSha256'] = hashlib.sha256(apk.read_bytes()).hexdigest()
        for tool in TOOLS:
            require(RULE_TEXT not in rules(tool), 'PREEXISTING_GUARD_' + tool)
        server = Canary(); threading.Thread(target=server.serve_forever, daemon=True).start()
        port = server.server_address[1]
        report['hostListenerBefore'] = host_control(server)
        report['positiveBefore'] = canary(server, True, report, 'positiveBefore')
        server6 = prepare_ipv6(report)
        require_ipv6(server6)
        port6 = server6.server_address[1] if server6 else None
        ports = {'iptables': port, 'ip6tables': port6}
        report['stage'] = 'installGuards'
        require(target_text(port) not in rules('iptables'), 'PREEXISTING_TARGET_GUARD')
        for tool in TOOLS:
            # Register cleanup before issuing the mutation, even if acknowledgement fails.
            installed.append((tool, RULE, RULE_TEXT))
            firewall(tool, '-I', 'OUTPUT', '1', *RULE)
        installed.append(('iptables', target_rule(port), target_text(port)))
        firewall('iptables', '-I', 'OUTPUT', '1', *target_rule(port))
        if server6:
            require(target_text(port6, TARGET6) not in rules('ip6tables'), 'PREEXISTING_IPV6_TARGET_GUARD')
            installed.append(('ip6tables', target_rule(port6, TARGET6), target_text(port6, TARGET6)))
            firewall('ip6tables', '-I', 'OUTPUT', '1', *target_rule(port6, TARGET6))
        require(all(guarded(tool, ports[tool]) for tool in TOOLS), 'GUARD_PREFIX_UNVERIFIED')
        report['guardBefore'] = {tool: guarded(tool, ports[tool]) for tool in TOOLS}
        report['stage'] = 'negativeBefore'
        report['ipv4DropCounterBeforeFlow'] = blocked_probe(server, report, 'negativeBefore', 'iptables')
        report['negativeBefore'] = True
        if server6:
            report['ipv6']['dropCounterBeforeFlow'] = blocked_probe(server6, report['ipv6'], 'negativeBefore', 'ip6tables', TARGET6)
            report['ipv6']['negativeBefore'] = True
        # Reuse the qualified startup-only journey: actual professional vault, cold process restart, authenticated Home.
        # This is not a repeat of full F2 and does not count as a new F2 PASS.
        # Sample the kernel's first OUTPUT rule throughout the journey. Any lost guard
        # aborts the synthetic flow; the positive/negative controls bracket it.
        report['stage'] = 'startupFlow'
        with subprocess.Popen(['node','scripts/diagnostics/ap02-native-device-v7.mjs'],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
            samples = 0
            deadline = time.monotonic() + 900
            try:
                while process.poll() is None:
                    require(time.monotonic() < deadline, 'STARTUP_DEADLINE')
                    require(all(guarded(tool, ports[tool]) for tool in TOOLS), 'GUARD_LOST_DURING_FLOW')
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
        report['guardAfter'] = {tool: guarded(tool, ports[tool]) for tool in TOOLS}
        require(all(report['guardAfter'].values()), 'GUARD_CHANGED')
        report['stage'] = 'negativeAfter'
        report['ipv4DropCounterAfterFlow'] = blocked_probe(server, report, 'negativeAfter', 'iptables')
        report['negativeAfter'] = True
        if server6:
            report['ipv6']['dropCounterAfterFlow'] = blocked_probe(server6, report['ipv6'], 'negativeAfter', 'ip6tables', TARGET6)
            report['ipv6']['negativeAfter'] = True
        report['stage'] = 'cleanup'
        report['status'] = 'PASS'
    except Exception as exc:
        if isinstance(exc, subprocess.CalledProcessError):
            report['commandFailure'] = {'exitCode':exc.returncode, 'operation':str(exc.cmd[1]) if isinstance(exc.cmd,(list,tuple)) and len(exc.cmd)>1 and exc.cmd[1] in ('get-state','get-serialno','shell','root','rev-parse') else 'other'}
        report['failure'] = type(exc).__name__ + ':' + (str(exc) if isinstance(exc, RuntimeError) else 'COMMAND_OR_EVIDENCE_FAILED')
    finally:
        cleanup = True
        for tool, args, rule_text in reversed(installed):
            try:
                if rule_text in rules(tool):
                    firewall(tool, '-D', 'OUTPUT', *args)
                require(rule_text not in rules(tool), 'GUARD_NOT_REMOVED')
            except Exception:
                cleanup = False
        report['cleanup'] = cleanup
        if report['status'] == 'PASS' and cleanup:
            try:
                report['stage'] = 'positiveAfterCleanup'
                def verify_restored():
                    require(identity() == original, 'SESSION_CHANGED_AFTER_CLEANUP')
                    for tool, _, rule_text in installed:
                        require(rule_text not in rules(tool), 'GUARD_REAPPEARED_AFTER_CLEANUP')
                verify_restored()
                report['hostListenerAfter'] = host_control(server)
                report['positiveAfterCleanup'] = canary(server, True, report, 'positiveAfterCleanup', verify=verify_restored)
                if server6:
                    report['ipv6']['hostListenerAfter'] = host_control(server6)
                    report['ipv6']['positiveAfterCleanup'] = canary(server6, True, report['ipv6'], 'positiveAfterCleanup', TARGET6, verify=verify_restored)
                require(identity() == report['session'], 'SESSION_CHANGED_AFTER_CLEANUP')
                if server6: report['ipv6']['status'] = 'PASS'
                report['stage'] = 'complete'
            except Exception as exc:
                report['status'] = 'FAIL'; report['failure'] = 'POST_CLEANUP_CONTROL_FAILED:' + (str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__)
        if not cleanup:
            report['status'] = 'FAIL'; report['failure'] = 'CLEANUP_FAILED'
        if server6:
            server6.shutdown(); server6.server_close()
        if server:
            server.shutdown(); server.server_close()
        (OUT/'network-attestation.json').write_text(json.dumps(report,indent=2)+'\n')
    print('OBS18_NETWORK_' + report['status'], report['api'])
    return 0 if report['status'] == 'PASS' else 1

if __name__ == '__main__':
    raise SystemExit(main())
