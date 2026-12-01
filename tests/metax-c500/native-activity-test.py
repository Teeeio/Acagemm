"""CPU scalar ports only: no vendor library, Torch, GPU or compiler."""
import copy
import ctypes
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('tested_native_activity', ROOT / 'tools/metax-c500/native_activity.py')
native = importlib.util.module_from_spec(spec)
with patch.object(ctypes, 'CDLL', side_effect=AssertionError('import must be inert')):
    spec.loader.exec_module(native)
IDENTITY = {'kind': 'maca-mcpti-kernel-mean-v1', 'statistic': 'arithmetic-mean',
            'timeScope': 'kernel-duration-sum-per-invocation', 'validated': True, 'fixture': True}

class Function:
    def __init__(self, function): self.function = function
    def __call__(self, *args): return self.function(*args)

class Library:
    def __init__(self):
        self.init_count = self.push_count = self.pop_count = self.run_count = 0
        self.clock, self.correlation, self.current = 1000, 0, None
        self.records = []
        self.mutate = lambda rows: None
        for name in ('init', 'push', 'pop', 'timestamp', 'flush', 'version'):
            setattr(self, 'acp_' + name, Function(getattr(self, name)))
    def init(self):
        self.init_count += 1
        return 0
    def version(self, pointer):
        pointer._obj.value = 18
        return 0
    def push(self, identity):
        assert self.current is None
        self.current = identity
        self.push_count += 1
        self.clock += 1000
        return 0
    def pop(self, identity):
        assert identity == self.current
        self.current = None
        self.pop_count += 1
        self.clock += 1000
        return 0
    def timestamp(self): return self.clock
    def run(self, durations, copy_bytes=0):
        assert self.current is not None
        self.run_count += 1
        def route(kind, cbid):
            self.correlation += 1
            correlation = self.correlation
            self.records.extend([
                {'type': 'external', 'externalKind': 3, 'externalId': str(self.current), 'correlationId': correlation},
                {'type': 'api', 'kind': kind, 'cbid': cbid, 'correlationId': correlation,
                 'processId': os.getpid(), 'threadId': threading.get_native_id(),
                 'startNs': str(self.clock), 'endNs': str(self.clock + 2), 'returnValue': 0}])
            return correlation
        for index, duration in enumerate(durations):
            correlation = route(5, 56 if index == 0 else 60)
            self.records.append({'type': 'kernel', 'kind': 10, 'correlationId': correlation,
                'startNs': str(self.clock + 10 + index * 10), 'endNs': str(self.clock + 10 + index * 10 + duration),
                'deviceId': 0, 'contextId': 1, 'streamId': index + 1, 'gridId': '0', 'graphId': 0xffffffff, 'graphNodeId': '0'})
        if copy_bytes:
            driver, runtime = route(4, 1), route(5, 1)
            self.records.append({'type': 'memcpy', 'kind': 1, 'correlationId': driver, 'runtimeCorrelationId': runtime,
                'startNs': str(self.clock + 10), 'endNs': str(self.clock + 17), 'bytes': str(copy_bytes),
                'deviceId': 0, 'contextId': 1, 'streamId': 1, 'graphId': 0, 'graphNodeId': '0'})
        return 'output'
    def flush(self, encoded):
        rows = [{'type': 'header', 'schemaVersion': 'acagemm.mcpti-raw/v2', 'mcptiVersion': 18,
                 'flushResult': 0, 'flushFlags': 0, 'flushPolicy': 'complete-records-only/v1',
                 'customKind': 3}] + copy.deepcopy(self.records)
        rows.append({'type': 'footer', 'recordCount': len(self.records), 'otherRecordCount': 0,
                     'decodeError': 0, 'dropQueryError': 0, 'dropped': 0, 'overflow': False})
        self.mutate(rows)
        Path(os.fsdecode(encoded)).write_text('\n'.join(json.dumps(r) for r in rows) + '\n', encoding='utf-8')
        self.records.clear()
        return 0

class NativeActivityTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500')
        self.directory = Path(self.temp.name) / 'native-activity'
        self.lib = Library()
        native._COLLECTOR = None
        self.probe = patch.object(native, 'probe_identity', return_value=copy.deepcopy(IDENTITY))
        self.loader = patch.object(native.ctypes, 'CDLL', return_value=self.lib)
        self.probe.start(); self.load_mock = self.loader.start()
    def tearDown(self):
        self.probe.stop(); self.loader.stop()
        native._COLLECTOR = None
        self.temp.cleanup()
    def test_timer_calls_once_integer_mean_and_separate_costs(self):
        timer = native.NativeTimer(self.directory)
        timer.begin(1, 2)
        for durations in ([10], [20, 30], [80]):
            self.assertEqual(timer.invoke(lambda d=durations: self.lib.run(d, 64)), 'output')
        result = timer.finish()
        self.assertEqual((self.lib.init_count, self.lib.run_count, self.lib.push_count, self.lib.pop_count), (1, 3, 3, 3))
        self.assertEqual(result['integerSampleSumsNs'], ['50', '80'])
        self.assertEqual(result['valuesUs'], [.05, .08])
        self.assertEqual(result['valueUs'], .065)
        self.assertEqual((result['p50Us'], result['p95Us'], result['minUs'], result['maxUs']), (.05, .05, .05, .08))
        self.assertEqual(result['timing'], IDENTITY)
        self.assertEqual(result['measurement'], native.MEASUREMENT)
        evidence = result['activityEvidence']
        self.assertEqual(evidence['measuredTotalKernelNs'], '130')
        self.assertEqual(evidence['kernel']['sumPerInvocationOverlapNs'], '10')
        self.assertEqual(evidence['memcpy']['sumDurationNs'], '14')
        self.assertEqual(evidence['memcpy']['bytes'], '128')
        self.assertEqual(evidence['warnings'][0]['kernelRecordCount'], 4)
        self.assertNotIn('calls', evidence)
        self.assertNotIn('apis', evidence)
        for key in ('artifact', 'setupArtifact', 'callBindingArtifact'):
            artifact = evidence[key]
            self.assertTrue(artifact['path'].startswith('native-activity/'))
            data = (self.directory.parent / artifact['path']).read_bytes()
            self.assertEqual(artifact['sha256'], 'sha256:' + hashlib.sha256(data).hexdigest())
            self.assertEqual(artifact['bytes'], len(data))
        second = native.NativeTimer(self.directory)
        second.begin(0, 1)
        second.invoke(lambda: self.lib.run([25]))
        other = second.finish()
        self.assertEqual(self.lib.init_count, 1)
        self.assertEqual(other['valueUs'], .025)
        self.assertNotEqual(other['activityEvidence']['artifact']['path'], evidence['artifact']['path'])
        self.assertEqual(second.ids, [4])
    def test_partial_count_and_overrun_do_not_call_extra_work(self):
        timer = native.NativeTimer(self.directory)
        timer.begin(1, 2)
        timer.invoke(lambda: self.lib.run([20]))
        with self.assertRaises(native.NativeActivityError) as error: timer.finish()
        self.assertIn('invalid_call_count_sites_or_clock', error.exception.details['reasons'])
        with self.assertRaises(native.NativeActivityError): timer.begin(1, 2)
        self.assertEqual(self.lib.run_count, 1)
        native._COLLECTOR = None
        timer = native.NativeTimer(self.directory)
        timer.begin(0, 1)
        timer.invoke(lambda: self.lib.run([20]))
        with self.assertRaises(native.NativeActivityError): timer.invoke(lambda: self.lib.run([20]))
        self.assertEqual(self.lib.run_count, 2)
    def test_workload_exception_pops_and_poisoned_does_not_retry(self):
        timer = native.NativeTimer(self.directory)
        timer.begin(0, 1)
        failure = RuntimeError('original workload failure')
        def bad(): raise failure
        with self.assertRaises(RuntimeError) as error: timer.invoke(bad)
        self.assertIs(error.exception, failure)
        self.assertEqual(self.lib.pop_count, 1)
        with self.assertRaises(native.NativeActivityError): timer.finish()
        with self.assertRaises(native.NativeActivityError): native.NativeTimer(self.directory).begin(0, 1)
        self.assertEqual(self.lib.init_count, 1)
    def test_rejects_missing_foreign_graph_and_incomplete_collection(self):
        mutations = {
            'drop': lambda rows: rows[-1].update(dropped=1),
            'overflow': lambda rows: rows[-1].update(overflow=True),
            'decode': lambda rows: rows[-1].update(decodeError=7),
            'count': lambda rows: rows[-1].update(recordCount=0),
            'version': lambda rows: rows[0].update(mcptiVersion=19),
            'foreign-thread': lambda rows: next(r for r in rows if r['type'] == 'api').update(threadId=-1),
            'graph-api': lambda rows: next(r for r in rows if r['type'] == 'api').update(cbid=333),
            'wrong-api': lambda rows: next(r for r in rows if r['type'] == 'api').update(cbid=55),
            'failed-api': lambda rows: next(r for r in rows if r['type'] == 'api').update(returnValue=1),
            'node': lambda rows: next(r for r in rows if r['type'] == 'kernel').update(graphNodeId='1'),
            'graph': lambda rows: next(r for r in rows if r['type'] == 'kernel').update(graphId=2),
            'missing-correlation': lambda rows: next(r for r in rows if r['type'] == 'kernel').update(correlationId=900),
            'missing-time': lambda rows: next(r for r in rows if r['type'] == 'kernel').update(startNs='0'),
        }
        for name, mutate in mutations.items():
            with self.subTest(name=name):
                native._COLLECTOR = None
                self.lib = Library(); self.load_mock.return_value = self.lib
                timer = native.NativeTimer(self.directory)
                timer.begin(0, 1)
                timer.invoke(lambda: self.lib.run([20]))
                self.lib.mutate = mutate
                with self.assertRaises(native.NativeActivityError) as error: timer.finish()
                self.assertFalse(error.exception.details.get('complete', False))
                self.assertNotIn('valueUs', error.exception.details)
                self.assertEqual(self.lib.run_count, 1)
                with self.assertRaises(native.NativeActivityError): timer.begin(0, 1)
    def test_setup_failure_prevents_invocation(self):
        self.lib.mutate = lambda rows: rows[-1].update(dropped=1)
        timer = native.NativeTimer(self.directory)
        with self.assertRaises(native.NativeActivityError) as error: timer.begin(50, 200)
        self.assertEqual(error.exception.code, 'MCPTI_SETUP_INCOMPLETE')
        self.assertEqual(self.lib.run_count, 0)

    def test_complete_flush_policy_required_at_setup_and_batch(self):
        mutations = {
            'legacy-undeclared': lambda header: (header.pop('flushFlags'), header.pop('flushPolicy')),
            'missing-flags': lambda header: header.pop('flushFlags'),
            'missing-policy': lambda header: header.pop('flushPolicy'),
            'forced': lambda header: header.update(flushFlags=1, flushPolicy='forced'),
            'forced-claimed-complete': lambda header: header.update(flushFlags=1),
            'boolean-is-not-zero-flags': lambda header: header.update(flushFlags=False),
            'unknown-policy': lambda header: header.update(flushPolicy='other'),
        }
        for phase in ('setup', 'batch'):
            for name, mutate in mutations.items():
                with self.subTest(phase=phase, policy=name):
                    native._COLLECTOR = None
                    self.lib = Library(); self.load_mock.return_value = self.lib
                    timer = native.NativeTimer(self.directory)
                    if phase == 'batch':
                        timer.begin(0, 1)
                        timer.invoke(lambda: self.lib.run([20]))
                    self.lib.mutate = lambda rows: mutate(rows[0])
                    with self.assertRaises(native.NativeActivityError) as error:
                        timer.begin(0, 1) if phase == 'setup' else timer.finish()
                    if phase == 'setup':
                        self.assertEqual(error.exception.code, 'MCPTI_SETUP_INCOMPLETE')
                        self.assertEqual(self.lib.run_count, 0)
                    else:
                        self.assertEqual(error.exception.details['reasons'],
                                         ['native_flush_policy_not_complete_records_only'])
                        self.assertFalse(error.exception.details['complete'])
                    with self.assertRaises(native.NativeActivityError): timer.begin(0, 1)

    def test_complete_flush_250_calls_zero_and_bounds_remain_fail_closed(self):
        for case in ('complete', 'zero', 'reversed', 'outside'):
            with self.subTest(case=case):
                native._COLLECTOR = None
                self.lib = Library(); self.load_mock.return_value = self.lib
                timer = native.NativeTimer(self.directory)
                timer.begin(50, 200)
                for _ in range(250): timer.invoke(lambda: self.lib.run([20]))
                def mutate(rows):
                    # The retained incident is scored call 41, not the batch tail.
                    kernel = [r for r in rows if r['type'] == 'kernel'][90]
                    if case == 'zero': kernel['endNs'] = kernel['startNs']
                    if case == 'reversed': kernel['endNs'] = str(int(kernel['startNs']) - 1)
                    if case == 'outside': kernel['endNs'] = str(self.lib.clock + 1)
                self.lib.mutate = mutate
                if case == 'complete':
                    result = timer.finish()
                    self.assertEqual(result['valueUs'], .02)
                    self.assertEqual(len(result['integerSampleSumsNs']), 200)
                    evidence = result['activityEvidence']
                    self.assertEqual((evidence['warmup'], evidence['samples'], evidence['callCount']), (50, 200, 250))
                    self.assertEqual(evidence['collection']['flushFlags'], 0)
                    self.assertEqual(evidence['collection']['flushPolicy'], 'complete-records-only/v1')
                    setup = json.loads(timer.setup_path.read_text(encoding='utf-8').splitlines()[0])
                    self.assertEqual((setup['flushFlags'], setup['flushPolicy']), (0, 'complete-records-only/v1'))
                else:
                    with self.assertRaises(native.NativeActivityError) as error: timer.finish()
                    expected = 'device_timestamp_outside_native_batch' if case == 'outside' else 'device_duration_nonpositive'
                    self.assertEqual(error.exception.details['reasons'], [expected])
                    self.assertFalse(error.exception.details['complete'])
                    self.assertNotIn('valueUs', error.exception.details)
                    self.assertNotIn('measuredTotalKernelNs', error.exception.details)
                    with self.assertRaises(native.NativeActivityError): timer.begin(50, 200)
                self.assertEqual((self.lib.run_count, self.lib.push_count, self.lib.pop_count), (250, 250, 250))

    def test_observed_runtime_memset_exact_route_and_rejected_variants(self):
        for variant in ('ordinary', 'zero-graph', 'unqualified-async', 'failed-api',
                        'missing-external', 'foreign-owner', 'graph-node', 'graph-id', 'graph-launch'):
            with self.subTest(variant=variant):
                native._COLLECTOR = None
                self.lib = Library(); self.load_mock.return_value = self.lib
                timer = native.NativeTimer(self.directory)
                timer.begin(0, 1)
                def invoke():
                    self.lib.run([20])
                    self.lib.correlation += 1
                    correlation, identity = self.lib.correlation, self.lib.current
                    external = {'type': 'external', 'externalKind': 3,
                                'externalId': str(identity), 'correlationId': correlation}
                    api = {'type': 'api', 'kind': 5, 'cbid': 146, 'correlationId': correlation,
                           'processId': os.getpid(), 'threadId': threading.get_native_id(),
                           'startNs': str(self.lib.clock), 'endNs': str(self.lib.clock + 2), 'returnValue': 0}
                    memset = {'type': 'memset', 'kind': 2, 'correlationId': correlation,
                              'startNs': str(self.lib.clock + 10), 'endNs': str(self.lib.clock + 17),
                              'bytes': '262144', 'deviceId': 0, 'contextId': 1, 'streamId': 1,
                              'graphNodeId': '0', 'graphId': 0xffffffff}
                    if variant == 'zero-graph': memset['graphId'] = 0
                    if variant == 'unqualified-async': api['cbid'] = 147
                    if variant == 'failed-api': api['returnValue'] = 1
                    if variant == 'foreign-owner': external['externalId'] = '999'
                    if variant == 'graph-node': memset['graphNodeId'] = '1'
                    if variant == 'graph-id': memset['graphId'] = 2
                    if variant == 'graph-launch': api['cbid'] = 333
                    self.lib.records.extend([api, memset])
                    if variant != 'missing-external': self.lib.records.append(external)
                timer.invoke(invoke)
                if variant in ('ordinary', 'zero-graph'):
                    result = timer.finish()
                    self.assertEqual(result['valueUs'], .02)
                    self.assertEqual(result['activityEvidence']['memset']['sumDurationNs'], '7')
                    self.assertEqual(result['activityEvidence']['memset']['bytes'], '262144')
                    warnings = [x for x in result['activityEvidence']['warnings']
                                if x['code'] == 'installed_runtime_memset_metadata_conflicts_with_header']
                    self.assertEqual(len(warnings), int(variant == 'ordinary'))
                else:
                    with self.assertRaises(native.NativeActivityError): timer.finish()
                    with self.assertRaises(native.NativeActivityError): timer.begin(0, 1)
    def test_probe_scalar_version_and_exact_files_without_activity(self):
        self.probe.stop()
        folder = self.directory.parent
        for name in ('native_activity.py', 'native_activity.cpp', 'libacagemm_mcpti.so', 'sdk.h'):
            (folder / name).write_bytes(name.encode())
        sdk_file = folder / 'sdk.h'
        digest = hashlib.sha256(sdk_file.read_bytes()).hexdigest()
        with patch.object(native, '__file__', str(folder / 'native_activity.py')), patch.object(native, '_SDK_FILES', {str(sdk_file): digest}):
            identity = native.probe_identity()
            self.assertEqual(identity['mcptiVersion'], 18)
            self.assertTrue(identity['validated'])
            self.assertEqual(identity['validationScope'], 'identity-and-version-admission-only')
            self.assertEqual(self.lib.init_count, 0)
            self.assertEqual(len(identity['nativeFiles']), 3)
            sdk_file.write_bytes(b'drift')
            with self.assertRaises(native.NativeActivityError) as error: native.probe_identity()
            self.assertEqual(error.exception.code, 'MCPTI_SDK_IDENTITY_MISMATCH')
        self.probe.start()

if __name__ == '__main__': unittest.main()
