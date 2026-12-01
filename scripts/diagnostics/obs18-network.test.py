"""Local protocol regressions; real loopback TCP, simulated Android transport."""
import importlib.util
import pathlib
import re
import socket
import subprocess
import threading
import unittest
from unittest.mock import patch

here = pathlib.Path(__file__).parent
spec = importlib.util.spec_from_file_location('obs18', here / 'obs18-network.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Protocol(unittest.TestCase):
    def setUp(self):
        self.server = m.Canary()
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def reply(self, args, *, exchange=False, echoed=False, rc=0, guest_rc=0, start=True, end=True, stderr=''):
        token = re.search(r"printf '%s\\n' ([0-9a-f]{32});", args[-1]).group(1)
        if exchange:
            with socket.create_connection(self.server.server_address, timeout=2) as connection:
                connection.sendall((token+'\n').encode())
                with connection.makefile('rb') as stream:
                    assert stream.readline().decode().strip() == token
        stdout = ('OBS18_NC_START\n' if start else '') + (token+'\n' if echoed else '') + (f'OBS18_NC_EXIT:{guest_rc}\n' if end else '')
        return subprocess.CompletedProcess(args, rc, stdout, stderr)

    def sample(self, **kw):
        with patch.object(m,'run',side_effect=lambda *args,**unused: self.reply(args,**kw)):
            return m.attempt_canary(self.server)

    def accepted(self, expected, **kw):
        report={}
        with patch.object(m,'run',side_effect=lambda *args,**unused: self.reply(args,**kw)), patch.object(m.time,'sleep'):
            return m.canary(self.server,expected,report,'positiveBefore' if expected else 'negativeBefore')

    def test_host_real_tcp(self):
        self.assertTrue(m.host_control(self.server))

    def test_valid_exchange(self):
        self.assertTrue(self.accepted(True,exchange=True,echoed=True))

    def test_valid_exchange_despite_nc_exit(self):
        self.assertTrue(self.accepted(True,exchange=True,echoed=True,guest_rc=1))

    def test_echo_without_host_rejected(self):
        with self.assertRaises(RuntimeError): self.accepted(True,echoed=True)

    def test_host_without_echo_rejected(self):
        with self.assertRaises(RuntimeError): self.accepted(True,exchange=True)

    def test_missing_exit_rejected(self):
        with self.assertRaises(RuntimeError): self.accepted(False,end=False,guest_rc=1)

    def test_unsupported_nc_rejected(self):
        with self.assertRaisesRegex(RuntimeError,'NC_UNSUPPORTED'): self.accepted(False,guest_rc=1,stderr='nc: invalid option')

    def test_adb_failure_rejected(self):
        with self.assertRaisesRegex(RuntimeError,'ADB_TRANSPORT_FAILED'): self.accepted(False,rc=1,guest_rc=1)

    def test_timeout_not_counted_as_block(self):
        with patch.object(m,'run',side_effect=subprocess.TimeoutExpired('adb',18)), self.assertRaisesRegex(RuntimeError,'ADB_TIMEOUT'):
            m.canary(self.server,False,{},'negativeBefore')

    def test_valid_denied_control(self):
        self.assertTrue(self.accepted(False,guest_rc=1,stderr='Connection timed out'))

    def test_leak_rejected_even_without_guest_echo(self):
        with self.assertRaises(RuntimeError): self.accepted(False,exchange=True,guest_rc=1)

    def test_zero_exit_no_exchange_rejected(self):
        with self.assertRaises(RuntimeError): self.accepted(False,guest_rc=0)

    def test_positive_retries_bounded(self):
        report={}
        with patch.object(m,'run',side_effect=lambda *a,**k:self.reply(a,guest_rc=1,stderr='Connection refused')) as run, patch.object(m.time,'sleep'), self.assertRaisesRegex(RuntimeError,'TCP_REFUSED'):
            m.canary(self.server,True,report,'positiveBefore')
        self.assertEqual(run.call_count,3)
        self.assertEqual(len(report['canaryDiagnostics']['positiveBefore']),3)

    def test_negative_never_retried(self):
        with patch.object(m,'run',side_effect=lambda *a,**k:self.reply(a,guest_rc=0)) as run, self.assertRaises(RuntimeError):
            m.canary(self.server,False,{},'negativeBefore')
        self.assertEqual(run.call_count,1)

    def test_targeted_guard_and_generic_guard_required(self):
        port=12345; target=m.target_text(port)
        for rows, expected in [([target,m.RULE_TEXT],True),([m.RULE_TEXT,target],False),([target],False),([target,m.RULE_TEXT,target],False),(['-A OUTPUT -j ACCEPT',target,m.RULE_TEXT],False)]:
            with self.subTest(rows=rows),patch.object(m,'rules',return_value=rows):
                self.assertEqual(m.guarded('iptables',port),expected)

    def test_targeted_counter_not_generic(self):
        with patch.object(m,'firewall',return_value='num pkts bytes target\n1 0 0 DROP all -- * *\n2 97 4000 DROP all -- * !lo'),patch.object(m,'guarded',return_value=True):
            self.assertEqual(m.counter('iptables',12345),0)

    def test_counter_rejects_bad_guard(self):
        with patch.object(m,'firewall',return_value='1 7 400 DROP all -- * *'),patch.object(m,'guarded',return_value=False),self.assertRaises(RuntimeError):
            m.counter('iptables',12345)

    def test_startup_contract(self):
        valid=dict(candidate=m.CANDIDATE,api=32,mode='startup-only',trial=1,syntheticOnly=True,productionRelease=False,fullF2Qualified=False,setupHome=True,coldAuthenticatedHome=True,forcedStop=True,absenceSamples=2)
        m.validate_startup(valid,m.CANDIDATE,32)
        for key in valid:
            invalid=valid.copy(); del invalid[key]
            with self.subTest(key=key),self.assertRaises(RuntimeError):m.validate_startup(invalid,m.CANDIDATE,32)

    def test_ipv6_target_guard(self):
        port = 12345
        self.assertIn('fec0::2/128', m.target_rule(port, m.TARGET6))
        with patch.object(m, 'rules', return_value=[m.target_text(port, m.TARGET6), m.RULE_TEXT]):
            self.assertTrue(m.guarded('ip6tables', port))
        with patch.object(m, 'rules', return_value=[m.RULE_TEXT]):
            self.assertFalse(m.guarded('ip6tables', port))
            self.assertTrue(m.guarded('ip6tables'))

    def test_ipv6_no_route_is_not_pass(self):
        for stdout, rc in [('', 1), ('local fec0::2 dev lo', 0)]:
            report = {'ipv6PositiveCanary': False}
            with patch.object(m, 'run', return_value=subprocess.CompletedProcess([], rc, stdout, '')):
                self.assertIsNone(m.prepare_ipv6(report))
            self.assertFalse(report['ipv6PositiveCanary'])
            self.assertEqual(report['ipv6']['status'], 'NOT_QUALIFIED')

    def test_ipv6_host_loopback(self):
        server = m.Canary(ipv6=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try: self.assertTrue(m.host_control(server))
        finally: server.shutdown(); server.server_close()

    def test_ipv6_positive_only_does_not_qualify(self):
        report = {'ipv6PositiveCanary': False}
        with patch.object(m, 'run', return_value=subprocess.CompletedProcess([], 0, 'fec0::2 dev wlan0', '')), patch.object(m, 'host_control', return_value=True), patch.object(m, 'canary', return_value=True):
            server = m.prepare_ipv6(report)
        try:
            self.assertTrue(report['ipv6PositiveCanary'])
            self.assertEqual(report['ipv6']['status'], 'POSITIVE_CONFIRMED')
        finally: server.shutdown(); server.server_close()

    def test_route_recovery_requires_counter(self):
        report={}
        def sample(category):
            return dict(category=category,transportOk=True,guestExit=1,hostConnections=0,hostReceived=False,guestEcho=False)
        with patch.object(m,'attempt_canary',side_effect=[sample('TCP_ROUTE_UNAVAILABLE'),sample('TCP_TIMEOUT')]), patch.object(m,'counter',side_effect=[3,3,3,6]), patch.object(m,'time'):
            self.assertEqual(m.blocked_probe(self.server,report,'negativeAfter','iptables'),3)
        self.assertEqual(len(report['canaryDiagnostics']['negativeAfter']),2)

    def test_blocked_probe_never_retries_leak(self):
        sample=dict(category='EXCHANGE_CONFIRMED',transportOk=True,guestExit=0,hostConnections=1,hostReceived=True,guestEcho=True)
        with patch.object(m,'attempt_canary',return_value=sample) as probe, patch.object(m,'counter',return_value=3), self.assertRaises(RuntimeError):
            m.blocked_probe(self.server,{},'negativeAfter','iptables')
        self.assertEqual(probe.call_count,1)

    def test_route_absence_exhausted_is_fail(self):
        sample=dict(category='TCP_ROUTE_UNAVAILABLE',transportOk=True,guestExit=1,hostConnections=0,hostReceived=False,guestEcho=False)
        with patch.object(m,'attempt_canary',return_value=sample) as probe, patch.object(m,'counter',return_value=3), patch.object(m,'time'), self.assertRaises(RuntimeError):
            m.blocked_probe(self.server,{},'negativeAfter','iptables')
        self.assertEqual(probe.call_count,3)

    def test_timeout_without_counter_is_fail_without_retry(self):
        sample=dict(category='TCP_TIMEOUT',transportOk=True,guestExit=1,hostConnections=0,hostReceived=False,guestEcho=False)
        with patch.object(m,'attempt_canary',return_value=sample) as probe, patch.object(m,'counter',return_value=3), self.assertRaises(RuntimeError):
            m.blocked_probe(self.server,{},'negativeAfter','iptables')
        self.assertEqual(probe.call_count,1)

    def test_post_cleanup_partial_exchange_then_success(self):
        partial=dict(category='HOST_TOKEN_OR_GUEST_ECHO_MISSING',transportOk=True,guestExit=1,hostConnections=1,hostReceived=False,guestEcho=False)
        success=dict(category='EXCHANGE_CONFIRMED',transportOk=True,guestExit=0,hostConnections=1,hostReceived=True,guestEcho=True)
        report={}
        with patch.object(m,'attempt_canary',side_effect=[partial,success]), patch.object(m.time,'sleep'):
            self.assertTrue(m.canary(self.server,True,report,'positiveAfterCleanup',m.TARGET6))
        self.assertEqual(len(report['canaryDiagnostics']['positiveAfterCleanup']),2)

    def test_post_cleanup_never_accepts_echo_without_host(self):
        bad=dict(category='TCP_NOT_OBSERVED',transportOk=True,guestExit=1,hostConnections=0,hostReceived=False,guestEcho=True)
        with patch.object(m,'attempt_canary',return_value=bad) as probe, self.assertRaises(RuntimeError):
            m.canary(self.server,True,{},'positiveAfterCleanup',m.TARGET6)
        self.assertEqual(probe.call_count,1)

    def test_post_cleanup_partial_exhausted(self):
        bad=dict(category='HOST_TOKEN_OR_GUEST_ECHO_MISSING',transportOk=True,guestExit=1,hostConnections=1,hostReceived=False,guestEcho=False)
        with patch.object(m,'attempt_canary',return_value=bad) as probe, patch.object(m.time,'sleep'), self.assertRaises(RuntimeError):
            m.canary(self.server,True,{},'positiveAfterCleanup',m.TARGET6)
        self.assertEqual(probe.call_count,3)

    def test_post_cleanup_transport_error_not_retried(self):
        bad=dict(category='ADB_TRANSPORT_FAILED',transportOk=False,guestExit=None,hostConnections=0,hostReceived=False,guestEcho=False)
        with patch.object(m,'attempt_canary',return_value=bad) as probe, self.assertRaises(RuntimeError):
            m.canary(self.server,True,{},'positiveAfterCleanup',m.TARGET6)
        self.assertEqual(probe.call_count,1)

    def test_readiness_transient_then_valid(self):
        identity=dict(serial='emulator-5554',bootId='boot-a',api=36)
        offline=subprocess.CalledProcessError(1,['adb','get-state'],stderr='error: device offline')
        report={}
        with patch.object(m,'probe_readiness',side_effect=[offline,identity]), patch.object(m.time,'sleep'):
            self.assertEqual(m.await_readiness(36,report,'beforeRoot'),identity)
        self.assertEqual([x['status'] for x in report['readiness']['beforeRoot']],['TRANSIENT','READY'])

    def test_readiness_unrecognized_failure_not_retried(self):
        error=subprocess.CalledProcessError(1,['adb','shell'],stderr='permission denied')
        with patch.object(m,'probe_readiness',side_effect=error) as probe, self.assertRaises(subprocess.CalledProcessError):
            m.await_readiness(36,{},'beforeRoot')
        self.assertEqual(probe.call_count,1)

    def test_readiness_changed_identity_rejected(self):
        before=dict(serial='emulator-5554',bootId='boot-a',api=36)
        after=dict(serial='emulator-5554',bootId='boot-b',api=36)
        with patch.object(m,'probe_readiness',return_value=after) as probe, self.assertRaisesRegex(RuntimeError,'SESSION_CHANGED'):
            m.await_readiness(36,{},'afterRoot',before)
        self.assertEqual(probe.call_count,1)

    def test_readiness_bounded(self):
        error=subprocess.CalledProcessError(1,['adb','get-state'],stderr='error: no devices/emulators found')
        with patch.object(m,'probe_readiness',side_effect=error) as probe, patch.object(m.time,'sleep'), self.assertRaisesRegex(RuntimeError,'READINESS_EXHAUSTED'):
            m.await_readiness(36,{},'beforeRoot')
        self.assertEqual(probe.call_count,6)

    def test_readiness_wrong_emulator_refused(self):
        with patch.object(m,'adb',side_effect=['device','physical-phone']), self.assertRaisesRegex(RuntimeError,'NOT_EMULATOR'):
            m.probe_readiness(36,False)

    def test_readiness_requires_boot_completed(self):
        with patch.object(m,'adb',side_effect=['device','emulator-5554']), patch.object(m,'shell',side_effect=['1','0']), self.assertRaisesRegex(RuntimeError,'BOOT_NOT_READY'):
            m.probe_readiness(36,False)

    def test_full_dual_stack_required(self):
        with self.assertRaisesRegex(RuntimeError,'IPV6_NOT_QUALIFIED'):
            m.require_ipv6(None)
        self.assertIs(m.require_ipv6(self.server),self.server)

if __name__=='__main__': unittest.main(verbosity=2)
