"""CPU-only ABBA checks; synthetic Event values are not C500 data."""
import datetime
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
from contextlib import contextmanager

ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('repro_fixture', Path(__file__).with_name('runner-test.py'))
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)
runner, base = fixture.runner, fixture.base
audit = runner._reproducibility_module()


class AuditTests(unittest.TestCase):
    setUp = fixture.RunnerTests.setUp

    def measure(self, args, argv):
        private = Path(argv[argv.index('--result-json') + 1])
        measurement_args = types.SimpleNamespace(**{**vars(args), 'result_json': str(private)})
        with patch.dict(os.environ, {base.DIAGNOSTICS_MODE_ENV: 'unavailable'}), patch.dict(sys.modules, {'torch': fixture.torch_double()}):
            status = runner.run_task(measurement_args,
                probe=lambda *a, **kw: {**fixture.probe(fixture.torch_double()), 'testDouble': True},
                collect_diagnostics=False)
        self.assertEqual(status, 0)
        return audit.load(private)

    def fixture(self, directory):
        root, env, args = fixture.RunnerTests().task_fixture(directory)
        env[base.DIAGNOSTICS_MODE_ENV] = 'real'
        task = json.loads((root / 'task.json').read_text('utf-8'))
        task.update({'taskId': 'task-fixture', 'deadlineAt': (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5)).isoformat(),
                     'semanticSnapshot': {'digest': 'semantic-fixture'}})
        task['candidate']['sourceRunId'] = 'source-fixture'
        task['payload'].update({'requestId': 'run-fixture', 'purpose': 'candidate', 'diagnosticsPlan': {
            'schemaVersion': 'operator-studio.diagnostic-plan/v1', 'policy': 'on-demand', 'profile': 'large', 'tools': [],
            'budgetMs': 180000, 'reproducibility': {'enabled': True, 'order': 'ABBA', 'budgetMs': 45000}}})
        task['matrix'].update({'warmup': 3, 'repeats': 7, 'settleTolerance': .02, 'maxSettlements': 3})
        base._write_json_atomic(root / 'task.json', task)
        expected = {'candidateSourceDigest': runner._sha(root / 'run.py'), 'oracleDigest': runner._sha(root / 'oracle.py'),
                    'binding': base._diagnostics_binding(task)}
        config = {'task': str(root / 'task.json'), 'taskDigest': audit.digest(root / 'task.json'),
                  'taskInputsDigest': audit.task_inputs_digest(task),
                  'candidate': str(root / 'run.py'), 'oracle': str(root / 'oracle.py'), 'expected': expected,
                  'profile': 'large', 'packageRoot': str(root), 'receipt': str(root / 'receipt.json')}
        return root, env, args, task, expected, config

    def ports(self, calls):
        inputs = {'gpu': fixture.DeviceTensorDouble()}
        def loader(path, root, oracle=False):
            role = 'baseline' if oracle else 'candidate'
            return types.SimpleNamespace(run=lambda value: calls.append((role, id(value))),
                get_benchmark_inputs=lambda: [{'name': 'large', 'inputs': inputs}, {'name': 'small', 'inputs': inputs}])
        return {'torch': fixture.torch_double(), 'load_operator': loader}

    def test_abba_order_counts_frozen_settings_and_single_inputs(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root, env, args, task, expected, config = self.fixture(directory)
            calls = []
            result = audit.observe(config, runner, **self.ports(calls))
            self.assertEqual(result['status'], 'completed')
            self.assertEqual([role for role, _ in calls], [r for r in audit.ORDER for _ in range(20)])
            self.assertEqual(len({identity for _, identity in calls}), 1)
            self.assertEqual([s['samples'] for s in result['segments']], [7] * 4)
            self.assertEqual([s['settlements'] for s in result['segments']], [2] * 4)
            self.assertEqual(result['comparison'], {'referenceRepeatChangePct': 0, 'candidateRepeatChangePct': 0,
                                                    'firstPairSpeedup': 1, 'lastPairSpeedup': 1})
            self.assertEqual(result['binding'], expected['binding'])
            self.assertTrue(result['advisoryOnly'])
            self.assertFalse(result['publishable'])
            self.assertNotIn('benchmark', result)

    def test_source_task_binding_and_primary_overrides_rejected_before_calls(self):
        for kind, code in (('source', 'SOURCE_DRIFT'), ('task', 'TASK_DRIFT'), ('binding', 'BINDING_INVALID'), ('profile', 'PLAN_INVALID')):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root, env, args, task, expected, config = self.fixture(directory)
                if kind == 'source': (root / 'run.py').write_text('changed', encoding='utf-8')
                if kind == 'task': (root / 'task.json').write_text('{}', encoding='utf-8')
                if kind == 'binding': config['expected']['binding']['sourceRunId'] = 'wrong'
                if kind == 'profile': config['profile'] = 'small'
                calls = []
                with self.assertRaises(audit.AuditError) as failure:
                    audit.observe(config, runner, **self.ports(calls))
                self.assertTrue(failure.exception.code.endswith(code))
                self.assertEqual(calls, [])

    def test_live_status_changes_between_segments_are_allowed_but_frozen_changes_fail(self):
        for change in ('runtime', 'payload', 'matrix', 'source'):
            with self.subTest(change=change), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root, env, args, task, expected, config = self.fixture(directory)
                calls, segments = [], []
                original = runner.benchmark_one
                def measure(*args, **kwargs):
                    stats = original(*args, **kwargs)
                    segments.append(stats)
                    if len(segments) == 1:
                        if change == 'source':
                            (root / 'run.py').write_text('changed during observation', encoding='utf-8')
                        else:
                            current = audit.load(root / 'task.json')
                            if change == 'runtime':
                                current.update({'status': 'running', 'progress': 92, 'logs': [{'stage': 'observing'}],
                                                'updatedAt': '2026-10-12T12:00:00Z', 'lastHeartbeatAt': '2026-10-12T12:00:00Z'})
                            elif change == 'payload':
                                current['payload']['diagnosticsPlan']['budgetMs'] += 1
                            else:
                                current['matrix']['repeats'] += 1
                            base._write_json_atomic(root / 'task.json', current)
                    return stats
                with patch.object(runner, 'benchmark_one', side_effect=measure):
                    if change == 'runtime':
                        result = audit.observe(config, runner, **self.ports(calls))
                        self.assertEqual(result['status'], 'completed')
                        self.assertEqual(result['taskInputsDigest'], config['taskInputsDigest'])
                        self.assertNotEqual(audit.digest(root / 'task.json'), config['taskDigest'])
                    else:
                        with self.assertRaises(audit.AuditError) as failure:
                            audit.observe(config, runner, **self.ports(calls))
                        self.assertEqual(failure.exception.code, 'METAX_MEASUREMENT_AUDIT_SOURCE_DRIFT' if change == 'source' else 'METAX_MEASUREMENT_AUDIT_TASK_DRIFT')
                self.assertEqual(len(segments), 4)
                self.assertEqual(len(calls), 80)

    def test_original_deadline_stops_observer_without_execution(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root, env, args, task, expected, config = self.fixture(directory)
            task['payload']['deadline'] = '2020-01-01T00:00:00Z'
            collector = runner._diagnostics_module().Collector(task, root, root / 'run.py', root / 'oracle.py', {}, base._write_json_atomic)
            with patch.dict(os.environ, env):
                result = audit.collect(task, root, root / 'run.py', root / 'oracle.py', expected, collector, runner,
                    execute=lambda *a: self.fail('expired task spawned observer'))
            self.assertEqual(result['error']['code'], 'METAX_MEASUREMENT_AUDIT_BUDGET_INSUFFICIENT')
            self.assertFalse(result['attempted'])

    def test_short_payload_deadline_caps_45_second_observer(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root, env, args, task, expected, config = self.fixture(directory)
            task['payload']['deadline'] = datetime.datetime.fromtimestamp(1017, datetime.timezone.utc).isoformat()
            base._write_json_atomic(root / 'task.json', task)
            collector = runner._diagnostics_module().Collector(task, root, root / 'run.py', root / 'oracle.py', {}, base._write_json_atomic)
            def execute(argv, cwd, stdout, stderr, timeout):
                self.assertEqual(timeout, 12)  # Original deadline minus five-second cleanup.
                audit.observe(audit.load(argv[-1]), runner, **self.ports([]))
                return {'exitCode': 0, 'timedOut': False, 'resourceRelease': {'confirmed': True}}
            with patch.dict(os.environ, env), patch('time.time', return_value=1000), patch('time.monotonic', return_value=10):
                result = audit.collect(task, root, root / 'run.py', root / 'oracle.py', expected, collector, runner, execute=execute)
            self.assertEqual(result['status'], 'completed', result)

    def test_observer_time_consumes_same_tool_budget_without_reset(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root, env, args, task, expected, config = self.fixture(directory)
            now, tool_allowances = [100.0], []
            diagnostic = runner._diagnostics_module()
            class Collector(diagnostic.Collector):
                def collect(self, kind):
                    tool_allowances.append((self.started, self.remaining()))
                    return {'status': 'not_requested', 'source': 'unavailable', 'real': False,
                            'simulated': False, 'attempted': False, 'code': 'fixture'}
            def execute(argv, cwd, stdout, stderr, timeout):
                if '--stage' in argv:
                    self.measure(args, argv)
                else:
                    self.assertEqual(timeout, 45)
                    audit.observe(audit.load(argv[-1]), runner, **self.ports([]))
                    now[0] += 30
                return {'exitCode': 0, 'timedOut': False, 'resourceRelease': {'confirmed': True}}
            with patch.dict(os.environ, env), patch('time.monotonic', side_effect=lambda: now[0]):
                self.assertEqual(runner.run_coordinated(args, execute=execute, collector_type=Collector), 0)
            self.assertEqual(tool_allowances, [(100, 145), (100, 145)])

    def test_coordinator_failure_preserves_formal_and_unknown_release_blocks(self):
        for outcome_kind in ('success', 'timeout', 'exit137', 'wrong-binding', 'unreleased', 'exception', 'baseline', 'baseline-top', 'disabled', 'old-plan'):
            with self.subTest(outcome=outcome_kind), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root, env, args, task, expected, config = self.fixture(directory)
                if outcome_kind == 'baseline': task['payload']['purpose'] = 'baseline'
                if outcome_kind == 'baseline-top': task['purpose'] = 'baseline'
                if outcome_kind == 'old-plan': task['payload']['diagnosticsPlan'].pop('reproducibility')
                if outcome_kind == 'disabled': task['payload']['diagnosticsPlan']['reproducibility']['enabled'] = False
                base._write_json_atomic(root / 'task.json', task)
                calls, timeouts, tool_calls = [], [], []
                formal, measured_tools = [], {}
                class Collector(runner._diagnostics_module().Collector):
                    def collect(collector_self, kind):
                        tool_calls.append(kind)
                        if outcome_kind in ('unreleased', 'exception'):
                            self.fail('unreleased observer started diagnostic tool')
                        return super().collect(kind)
                def execute(argv, cwd, stdout, stderr, timeout):
                    if '--stage' in argv:
                        calls.append('measurement-exited')
                        measured = self.measure(args, argv)
                        formal.extend(measured['benchmark'])
                        measured_tools.update({kind: measured[kind] for kind in ('tracer', 'profiler')})
                        return {'exitCode': 0, 'timedOut': False, 'resourceRelease': {'confirmed': True}}
                    self.assertEqual(calls, ['measurement-exited'])
                    self.assertFalse((root / 'result.json').exists())
                    calls.append('observation')
                    timeouts.append(timeout)
                    if outcome_kind == 'exception': raise RuntimeError('lost subprocess receipt')
                    child_config = audit.load(argv[-1])
                    record = audit.observe(child_config, runner, **self.ports([]))
                    if outcome_kind == 'wrong-binding':
                        record['binding']['runId'] = 'another-run'
                        base._write_json_atomic(Path(child_config['receipt']), record)
                    return {'exitCode': 137 if outcome_kind == 'exit137' else 0,
                            'timedOut': outcome_kind == 'timeout', 'resourceRelease': {'confirmed': outcome_kind != 'unreleased'}}
                with patch.dict(os.environ, env), patch.dict(sys.modules, {'torch': None}):
                    status = runner.run_coordinated(args, execute=execute, collector_type=Collector)
                result = audit.load(root / 'result.json')
                self.assertEqual(result['benchmark'], formal)
                self.assertEqual(result['correctness']['passedCases'], 24)
                if outcome_kind in ('unreleased', 'exception'):
                    self.assertEqual(status, 1)
                    self.assertEqual(result['error']['code'], 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED')
                    self.assertEqual({kind: result[kind] for kind in ('tracer', 'profiler')}, measured_tools)
                    self.assertEqual(tool_calls, [])
                else:
                    self.assertEqual(status, 0, result)
                if outcome_kind in ('baseline', 'baseline-top', 'disabled', 'old-plan'):
                    self.assertEqual(calls, ['measurement-exited'])
                    self.assertEqual(result['measurementAudit']['status'], 'not_requested')
                    self.assertFalse(result['measurementAudit']['attempted'])
                    self.assertFalse(result['measurementAudit']['usableForOptimization'])
                    self.assertFalse(result['measurementAudit']['publishable'])
                    self.assertEqual(result['measurementAudit']['segments'], [])
                else:
                    observed = result['measurementAudit']
                    self.assertEqual(observed['usableForOptimization'], outcome_kind == 'success')
                    self.assertTrue(0 < timeouts[0] <= 45)
                    self.assertFalse(observed['publishable'])
                    if outcome_kind == 'timeout': self.assertEqual(observed['status'], 'timeout')


class InterleavedTests(unittest.TestCase):
    """CPU doubles exercise source comparison; they make no C500 timing claim."""

    setUp = fixture.RunnerTests.setUp

    def interleaved_fixture(self, directory):
        root, env, args, task, expected, config = AuditTests.fixture(self, directory)
        comparison = "# CPU comparison source fixture, never executed on a GPU\ndef run(x): return x['x'] + 1\n"
        attempt = root / 'analysis' / 'interleaved-fixture'
        attempt.mkdir(parents=True)
        (attempt / 'comparison.py').write_bytes(comparison.encode('utf-8'))
        task['candidate']['sourceRunId'] = None
        task['matrix']['correctnessCases'] = 24
        task['matrix']['warmup'] = 2
        task['matrix']['repeats'] = 3
        task['matrix']['maxSettlements'] = 8
        task['matrix']['testSpec'] = {
            'correctness': {'requestedCases': 24, 'atol': .001, 'rtol': .002,
                            'requiredCategories': ['minimal', 'representative', 'boundary', 'ragged']},
            'benchmark': {'requiredProfiles': ['large', 'small', 'boundary'], 'primaryProfile': 'large'},
        }
        oracle = ("import torch\ndef run(x): return x['x'] + 1\nreference = run\n"
                  "def get_test_cases(): return [{'name': f'{category}-pattern-{i}', 'category': category, "
                  "'inputs': {'x': i, 'gpu': torch.Tensor()}} for category in "
                  "('minimal','representative','boundary','ragged') for i in range(6)]\n"
                  "def get_benchmark_inputs(): return [{'name': name, 'inputs': {'x': i + 1, 'gpu': torch.Tensor()}} "
                  "for i, name in enumerate(('large','small','boundary'))]\n")
        (root / 'oracle.py').write_bytes(oracle.encode('utf-8'))
        task['payload']['oracleRunPy'] = oracle
        expected['oracleDigest'] = audit.digest(root / 'oracle.py')
        source = {'schemaVersion': 'operator-studio.diagnostic-comparison-source/v1',
                  'runPy': comparison, 'sourceDigest': audit.digest(attempt / 'comparison.py'),
                  'origin': {'sourceProjectId': 'project-comparison-fixture', 'importedHead': 'a' * 40,
                             'snapshotDigest': 'sha256:' + 'b' * 64,
                             'sourceDigest': 'sha256:' + 'c' * 64}}
        task['payload']['diagnosticsPlan']['reproducibility'] = {
            'enabled': True, 'mode': 'candidate-interleaved/v1', 'order': 'ABBA-BAAB',
            'budgetMs': 45000, 'comparisonSource': source}
        base._write_json_atomic(root / 'task.json', task)
        expected['binding'] = base._diagnostics_binding(task)
        config.update(taskInputsDigest=audit.task_inputs_digest(task),
                      comparison=str(attempt / 'comparison.py'), receipt=str(attempt / 'receipt.json'),
                      correctnessDefaults={'atol': .5, 'rtol': .5})
        return root, env, args, task, expected, config

    def observation_ports(self, root, *, wrong_role=None, mutate_sample=False, no_launches=False, comparison_path=None):
        comparison_path = Path(comparison_path or root / 'analysis' / 'interleaved-fixture' / 'comparison.py')
        calls, correctness_calls, witness_calls = [], [], []
        profiles = [{'name': name, 'inputs': {'x': index + 1, 'gpu': fixture.DeviceTensorDouble(),
                                            'profile_fixture': name}}
                    for index, name in enumerate(('large', 'small', 'boundary'))]
        cases = [{'name': f'{category}-pattern-{index}', 'category': category,
                  'inputs': {'x': index, 'gpu': fixture.DeviceTensorDouble()}}
                 for category in ('minimal', 'representative', 'boundary', 'ragged') for index in range(6)]
        modules = {}
        for role in ('oracle', 'comparison', 'candidate'):
            def run(inputs, role=role):
                calls.append((role, inputs.get('profile_fixture'), id(inputs)))
                return inputs['x'] + (99 if role == wrong_role else 1)
            modules[role] = types.SimpleNamespace(run=run)
        modules['oracle'].reference = lambda inputs: inputs['x'] + 1
        modules['oracle'].get_test_cases = lambda: cases
        modules['oracle'].get_benchmark_inputs = lambda: profiles
        def loader(path, package_root, oracle=False):
            role = 'oracle' if oracle else 'comparison' if Path(path).name == 'comparison.py' else 'candidate'
            self.assertEqual(Path(package_root), comparison_path.parent if role == 'comparison' else root)
            return modules[role]
        def correctness(module, torch, count, atol, rtol, test_spec, oracle_module):
            role = next(role for role, value in modules.items() if value is module)
            correctness_calls.append((role, count, atol, rtol, oracle_module is modules['oracle']))
            return base._run_correctness(module, torch, count, atol, rtol, test_spec, oracle_module)
        def fingerprint(inputs, torch):
            material = str(inputs['x']) + ':' + str(inputs.get('profile_fixture'))
            return 'sha256:' + hashlib.sha256(material.encode()).hexdigest(), [
                {'name': 'inputs.gpu', 'shape': [1], 'dtype': 'fixture-int64', 'device': 'cuda:0'}]
        class Witness:
            def __enter__(inner): return inner
            def __exit__(inner, *args): return False
            def invoke(inner, role, profile, phase, ordinal, function, inputs):
                witness_calls.append((role, profile, phase, ordinal, id(inputs)))
                output = function(inputs)
                if mutate_sample and phase == 'sample': inputs['x'] += 1
                launches = [] if no_launches else [{'loadId': 'fixture-load-' + role,
                    'function': 'fixture-function-' + role, 'name': 'fixture-kernel-' + role,
                    'stream': 'fixture-stream-0', 'role': role, 'profile': profile, 'phase': phase,
                    'ordinal': ordinal, 'hostStartNs': 1000, 'hostEndNs': 2234, 'hostSubmitNs': 1234}]
                return output, launches
            def records(inner):
                return [{'loadId': 'fixture-load-' + role, 'role': role,
                         'sourceDigest': audit.digest(comparison_path if role == 'comparison' else root / 'run.py'),
                         'binarySha256': 'sha256:' + ('d' if role == 'comparison' else 'e') * 64,
                         'binaryBytes': 1, 'scope': 'actual-load-binary-return-and-launch-handle',
                         'function': 'fixture-function-' + role, 'name': 'fixture-kernel-' + role,
                         'bindings': [{'role': role}]}
                        for role in ('comparison', 'candidate')]
        def witness_factory(*, source_paths, clock_ns):
            self.assertEqual(set(source_paths), {'comparison', 'candidate'})
            self.assertEqual(Path(source_paths['candidate']), root / 'run.py')
            self.assertEqual(Path(source_paths['comparison']), comparison_path)
            return Witness()
        def activity(functions, inputs, witness, torch, profile, clock_ns):
            self.assertEqual(set(functions), {'comparison', 'candidate'})
            return {'status': 'unknown', 'instrumented': True, 'roles': [], 'profile': profile,
                    'unknownReason': 'CPU_FIXTURE_KINETO_UNAVAILABLE: explicit CPU double has no device activity capability.'}
        ticks = iter(range(0, 10000000, 100))
        ports = dict(torch=fixture.torch_double(), load_operator=loader, clock_ns=lambda: next(ticks),
                     correctness_runner=correctness, input_fingerprinter=fingerprint,
                     witness_factory=witness_factory, device_activity=activity)
        return ports, calls, correctness_calls, witness_calls

    def test_interleaved_retains_dual_correctness_all_profiles_order_and_raw_samples(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root, env, args, task, expected, config = self.interleaved_fixture(directory)
            ports, calls, correct, witnessed = self.observation_ports(root)
            result = audit.observe(config, runner, **ports)
            self.assertEqual(result['status'], 'completed')
            self.assertEqual(result['mode'], 'candidate-interleaved/v1')
            self.assertEqual(result['binding'], expected['binding'])
            self.assertIsNone(result['binding']['sourceRunId'])
            self.assertTrue(result['advisoryOnly']); self.assertFalse(result['publishable'])
            self.assertNotIn('benchmark', result)
            self.assertNotIn('runPy', result['comparisonSource'])
            self.assertEqual(result['oracleDigest'], expected['oracleDigest'])
            self.assertEqual(set(result['correctness']), {'comparison', 'candidate'})
            self.assertTrue(all(result['correctness'][role]['passedCases'] == 24 for role in ('comparison', 'candidate')))
            self.assertEqual(correct, [('comparison', 24, .001, .002, True), ('candidate', 24, .001, .002, True)])
            self.assertEqual([profile['name'] for profile in result['profiles']], ['large', 'small', 'boundary'])
            schedule = ['comparison', 'candidate', 'candidate', 'comparison',
                        'candidate', 'comparison', 'comparison', 'candidate']
            for profile in result['profiles']:
                samples = profile['samples']
                self.assertEqual(len(samples), 8 * task['matrix']['repeats'])
                self.assertEqual([sample['role'] for sample in samples], schedule * 3)
                self.assertEqual(len({identity for role, name, phase, ordinal, identity in witnessed
                                      if name == profile['name']}), 1)
                for sample in samples:
                    self.assertEqual(sample['wholeRunEventUs'], 2)
                    self.assertGreaterEqual(sample['hostCallNs'], 0)
                    self.assertEqual(sample['launches'][0]['loadId'], 'fixture-load-' + sample['role'])
                self.assertTrue(profile['inputFingerprint'].startswith('sha256:'))
            self.assertTrue(result['deviceActivity']['instrumented'])
            self.assertEqual(result['deviceActivity']['status'], 'unknown')
            self.assertTrue(result['deviceActivity']['profiles'][0]['unknownReason'])
            self.assertEqual(len([call for call in calls if call[0] == 'oracle']), 0)
            self.assertTrue(all(name is not None for role, name, phase, ordinal, identity in witnessed))

    def test_interleaved_null_binding_does_not_relax_other_identity_or_legacy(self):
        for field in ('runId', 'taskId', 'candidateDigest', 'semanticDigest'):
            with self.subTest(field=field), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root, env, args, task, expected, config = self.interleaved_fixture(directory)
                config['expected']['binding'][field] = None
                with self.assertRaises(audit.AuditError): audit.validate_config(config, runner)
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root, env, args, task, expected, config = self.interleaved_fixture(directory)
            plan = task['payload']['diagnosticsPlan']['reproducibility']
            plan.pop('mode'); plan.pop('comparisonSource'); plan['order'] = 'ABBA'
            base._write_json_atomic(root / 'task.json', task)
            config['taskInputsDigest'] = audit.task_inputs_digest(task)
            with self.assertRaises(audit.AuditError) as failure: audit.validate_config(config, runner)
            self.assertEqual(failure.exception.code, 'METAX_MEASUREMENT_AUDIT_BINDING_INVALID')

    def test_interleaved_comparison_and_original_plan_drift_fail_before_calls(self):
        for change in ('bytes', 'digest', 'origin', 'extra', 'order', 'budget', 'source_file'):
            with self.subTest(change=change), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root, env, args, task, expected, config = self.interleaved_fixture(directory)
                plan = task['payload']['diagnosticsPlan']['reproducibility']; source = plan['comparisonSource']
                if change == 'bytes': source['runPy'] += '# changed'
                if change == 'digest': source['sourceDigest'] = 'sha256:' + '0' * 64
                if change == 'origin': source['origin']['sourceProjectId'] = ''
                if change == 'extra': source['command'] = 'forbidden fixture command'
                if change == 'order': plan['order'] = 'ABBA'
                if change == 'budget': plan['budgetMs'] += 1
                if change == 'source_file': Path(config['comparison']).write_text('changed', encoding='utf-8')
                base._write_json_atomic(root / 'task.json', task)
                config['taskInputsDigest'] = audit.task_inputs_digest(task)
                ports, calls, correct, witnessed = self.observation_ports(root)
                with self.assertRaises(audit.AuditError): audit.observe(config, runner, **ports)
                self.assertEqual(calls, []); self.assertEqual(correct, []); self.assertEqual(witnessed, [])

    def test_interleaved_both_sources_must_pass_original_full_correctness(self):
        for role in ('comparison', 'candidate'):
            with self.subTest(role=role), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root, env, args, task, expected, config = self.interleaved_fixture(directory)
                ports, calls, correct, witnessed = self.observation_ports(root, wrong_role=role)
                with self.assertRaises(audit.AuditError): audit.observe(config, runner, **ports)
                self.assertFalse(any(call[2] in ('sample', 'instrumented') for call in witnessed),
                                 'failed correctness cannot start timed or instrumented observations')
                if Path(config['receipt']).exists():
                    self.assertNotEqual(audit.load(config['receipt'])['status'], 'completed')

    def test_interleaved_input_mutation_cannot_succeed(self):
        for issue in ('mutation',):
            with self.subTest(issue=issue), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root, env, args, task, expected, config = self.interleaved_fixture(directory)
                ports, calls, correct, witnessed = self.observation_ports(root,
                    mutate_sample=issue == 'mutation', no_launches=issue == 'no-launch')
                with self.assertRaises(audit.AuditError): audit.observe(config, runner, **ports)
                if Path(config['receipt']).exists():
                    self.assertNotEqual(audit.load(config['receipt'])['status'], 'completed')

    def test_interleaved_receipt_rejects_raw_role_time_load_count_and_source_tampering(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root, env, args, task, expected, config = self.interleaved_fixture(directory)
            ports, calls, correct, witnessed = self.observation_ports(root)
            result = audit.observe(config, runner, **ports)
            audit.validate_interleaved_receipt(result, task, config)
            for issue in ('role', 'ordinal', 'event-bool', 'host-clock', 'function', 'count', 'source', 'profiles', 'correctness'):
                with self.subTest(issue=issue):
                    changed = copy.deepcopy(result)
                    sample = changed['profiles'][0]['samples'][0]
                    if issue == 'role': sample['role'] = 'candidate'
                    if issue == 'ordinal': sample['ordinal'] += 1
                    if issue == 'event-bool': sample['wholeRunEventUs'] = True
                    if issue == 'host-clock': sample['hostEndNs'] += 1
                    if issue == 'function': sample['launches'][0]['function'] = 'foreign-function'
                    if issue == 'count': changed['settings']['repeats'] += 1
                    if issue == 'source': changed['comparisonSource']['sourceDigest'] = 'sha256:' + '0' * 64
                    if issue == 'profiles': changed['profiles'].pop()
                    if issue == 'correctness': changed['correctness']['comparison']['passedCases'] -= 1
                    with self.assertRaises(audit.AuditError) as failure:
                        audit.validate_interleaved_receipt(changed, task, config)
                    self.assertEqual(failure.exception.code, 'METAX_MEASUREMENT_AUDIT_RECEIPT_INVALID')

    def test_interleaved_coordinator_retains_formal_rows_and_release_barrier(self):
        for outcome in ('success', 'foreign-function', 'unreleased'):
            with self.subTest(outcome=outcome), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root, env, args, task, expected, config = self.interleaved_fixture(directory)
                order, formal = [], []
                class Collector(runner._diagnostics_module().Collector):
                    def collect(inner, kind):
                        self.assertNotEqual(outcome, 'unreleased', 'unknown observer release must block tools')
                        order.append('tool-' + kind)
                        return {'status': 'not_requested', 'source': 'unavailable', 'real': False,
                                'simulated': False, 'attempted': False, 'code': 'CPU_FIXTURE_NOT_REQUESTED'}
                def execute(argv, cwd, stdout, stderr, timeout):
                    if '--stage' in argv:
                        order.append('measurement')
                        measured = AuditTests.measure(self, args, argv)
                        formal.extend(measured['benchmark'])
                    else:
                        self.assertEqual(order, ['measurement'])
                        order.append('observation')
                        self.assertLessEqual(timeout, 45)
                        child = audit.load(argv[-1])
                        ports, calls, correct, witnessed = self.observation_ports(root, comparison_path=child['comparison'])
                        receipt = audit.observe(child, runner, **ports)
                        if outcome == 'foreign-function':
                            receipt['profiles'][0]['samples'][0]['launches'][0]['function'] = 'foreign-function'
                            base._write_json_atomic(Path(child['receipt']), receipt)
                    return {'exitCode': 0, 'timedOut': False,
                            'resourceRelease': {'confirmed': outcome != 'unreleased' or '--stage' in argv}}
                env[base.DIAGNOSTICS_MODE_ENV] = 'real'
                with patch.dict(os.environ, env), patch.dict(sys.modules, {'torch': None}):
                    status = runner.run_coordinated(args, execute=execute, collector_type=Collector)
                result = audit.load(root / 'result.json')
                self.assertEqual(result['benchmark'], formal)
                self.assertEqual(result['correctness']['passedCases'], 24)
                if outcome == 'unreleased':
                    self.assertEqual(status, 1)
                    self.assertEqual(result['error']['code'], 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED')
                    self.assertEqual(order, ['measurement', 'observation'])
                else:
                    self.assertEqual(status, 0, result)
                    self.assertEqual(result['measurementAudit']['status'], 'completed' if outcome == 'success' else 'failed')
                    self.assertFalse(result['measurementAudit']['usableForOptimization'])
                    self.assertEqual(order, ['measurement', 'observation', 'tool-tracer', 'tool-profiler'])


class DeviceActivityTests(unittest.TestCase):
    """Default activity reader uses explicit Kineto ns, never Event/host substitutes."""

    def activity_fixture(self, issue=None):
        calls, events = [], []
        schedule = ['comparison', 'candidate', 'candidate', 'comparison',
                    'candidate', 'comparison', 'comparison', 'candidate'] * 2
        for index, role in enumerate(schedule):
            start = index * (50 if issue == 'overlap' else 1000)
            event = types.SimpleNamespace(device_type=lambda: types.SimpleNamespace(name='CUDA'),
                start_ns=lambda start=start: start,
                name=lambda: 'foreign-kernel' if issue == 'name' else 'fixture-kernel')
            if issue == 'missing-unit':
                event.duration = lambda: 200  # Intentionally no explicit-ns API.
            else:
                event.end_ns = lambda start=start: start + 200
            events.append(event)
        if issue == 'count': events.pop()
        capture = types.SimpleNamespace(profiler=types.SimpleNamespace(
            kineto_results=types.SimpleNamespace(events=lambda: events)))
        @contextmanager
        def profile(**kwargs):
            self.assertEqual(kwargs, {'activities': ['cpu-fixture', 'cuda-fixture'],
                'record_shapes': False, 'profile_memory': False, 'with_stack': False})
            yield capture
        torch = fixture.torch_double()
        torch.profiler = types.SimpleNamespace(
            ProfilerActivity=types.SimpleNamespace(CUDA='cuda-fixture', CPU='cpu-fixture'),
            supported_activities=lambda: ['cpu-fixture'] if issue == 'unsupported' else ['cpu-fixture', 'cuda-fixture'],
            profile=profile)
        class Witness:
            def invoke(inner, role, name, phase, ordinal, function, inputs):
                self.assertEqual(phase, 'instrumented')
                calls.append((role, phase, ordinal))
                return function(inputs), [{'loadId': 'fixture-load-' + role, 'function': 'fixture-function-' + role,
                    'name': 'fixture-kernel', 'stream': 'stream-fixture', 'role': role, 'ordinal': ordinal}]
        ticks = iter(range(0, 100000, 100))
        return {'comparison': lambda inputs: fixture.DeviceTensorDouble(),
                'candidate': lambda inputs: fixture.DeviceTensorDouble()}, Witness(), torch, lambda: next(ticks), calls

    def test_default_device_activity_retains_separate_explicit_end_minus_start_ns(self):
        functions, witness, torch, clock, calls = self.activity_fixture()
        result = audit.collect_device_activity(functions, {}, witness, torch, 'boundary', clock)
        self.assertEqual(result['status'], 'observed', result)
        self.assertTrue(result['instrumented'])
        self.assertEqual(result['timeUnit'], 'ns')
        self.assertEqual(len(calls), 16)
        self.assertEqual([role['role'] for role in result['roles']], ['comparison', 'candidate'])
        for role in result['roles']:
            self.assertEqual(len(role['calls']), 8)
            self.assertEqual(len(role['deviceEvents']), 8)
            for event in role['deviceEvents']:
                self.assertEqual(event['durationNs'], 200)
                self.assertEqual(event['timeUnit'], 'ns')
                self.assertTrue(event['unitAuthority'].startswith('torch Kineto'))
                self.assertNotIn('wholeRunEventUs', event)
        self.assertNotIn('samples', result)

    def test_missing_capability_units_or_exact_workload_keeps_unknown_without_substitution(self):
        for issue in ('unsupported', 'missing-unit', 'overlap', 'count', 'name'):
            with self.subTest(issue=issue):
                functions, witness, torch, clock, calls = self.activity_fixture(issue)
                result = audit.collect_device_activity(functions, {}, witness, torch, 'boundary', clock)
                self.assertEqual(result['status'], 'unknown')
                self.assertTrue(result['instrumented'])
                self.assertIsNone(result['timeUnit'])
                self.assertTrue(result['unknownReason'])
                self.assertEqual(result['roles'], [])
                if issue == 'unsupported': self.assertEqual(calls, [])


class ReleasedReferenceTests(unittest.TestCase):
    setUp = fixture.RunnerTests.setUp

    def reference_fixture(self, directory):
        root, env, args, task, expected, config = AuditTests().fixture(directory)
        source = (root / 'oracle.py').read_text('utf-8')
        (root / 'run.py').write_bytes(source.encode('utf-8'))
        task['purpose'] = 'analysis'
        task['candidate'].update(sourceRunId=None, digest=runner._sha(root / 'oracle.py'))
        task['payload'].update(purpose='analysis', mode=audit.REFERENCE_MODE, analysisOnly=True, checks=['diagnostics'], runPy=source,
            diagnosticExecutionBinding={'sourceEnvironmentDigest':'sha256:'+'a'*64,'diagnosticEnvironmentDigest':'sha256:'+'b'*64,'observed':{'vendor':'metax','deviceName':'MetaX C500','versions':fixture.POLICY}},
            analysisSource={'queueTaskId':'old-queue','backendTaskId':'old-native','candidateSourceDigest':runner._sha(root/'run.py'),
                            'sourcePurpose':'baseline','sourceResultDigest':'sha256:'+'d'*64})
        task['payload']['diagnosticsPlan'].update(reason='CPU-only source binding fixture', baselineComparison=False,
            reproducibility={'enabled':True,'mode':audit.REFERENCE_MODE,'order':'ABBA','budgetMs':45000})
        expected.update(candidateSourceDigest=runner._sha(root/'run.py'), binding=base._diagnostics_binding(task))
        config.update(taskInputsDigest=audit.task_inputs_digest(task), expected=expected)
        base._write_json_atomic(root/'task.json',task)
        return root,env,args,task,expected,config

    def reference_events(self, issue=None, epoch=0):
        events=[]
        class DeviceType:
            def __init__(inner,kind,text=None):inner.name,inner.text=kind,text or 'DeviceType.'+kind
            def __str__(inner):return inner.text
        def event(name, kind, start, end, correlation=None, text=None):
            row=types.SimpleNamespace(name=lambda:name,device_type=lambda:DeviceType(kind,text),
                start_ns=lambda:start,end_ns=lambda:end)
            if correlation is not None: row.correlation_id=lambda:correlation
            return row
        for i,role in enumerate(audit.ORDER):
            t=epoch+i*1000
            label='operator_studio.released_reference.'+str(i)+'.'+role
            if issue!='no-cpu':
                events.append(event(label,'AlienDevice' if issue=='unknown-owned' else 'CPU',t,t+900,
                    text='DeviceType.CUDA' if issue=='conflict-owned' else None))
            if issue in ('gpu-annotations','no-cpu'):
                events.append(event(label,'CUDA',t+20,t+850))
            events.append(event('aten::not_runtime' if issue=='api' else 'cudaLaunchKernel','CPU',t+10,t+50,i+1))
            d=event('ordinary_torch_kernel','CUDA',t+(0 if issue=='clock' else 30),t+200,99 if issue=='correlation' else i+1)
            if issue=='units': del d.start_ns
            d.device_index=lambda:-1  # Retain native metadata; it does not establish a device identity.
            events.append(d)
        if issue=='unknown-other':events.append(event('aten::unrelated','AlienDevice',epoch,epoch+1))
        if issue=='read-error':
            bad=event('aten::unrelated','CPU',epoch,epoch+1)
            def unavailable():raise RuntimeError('fixture getter failed')
            bad.start_ns=unavailable;events.append(bad)
        if issue=='event-limit':events.extend(event('aten::unrelated','CPU',epoch,epoch+1) for _ in range(4097-len(events)))
        if issue=='byte-limit':events.extend(event('x'*4096,'CPU',epoch,epoch+1) for _ in range(600))
        if issue=='name-limit':events.append(event('x'*4097,'CPU',epoch,epoch+1))
        if issue=='enum-limit':events.append(event('aten::unrelated','CPU',epoch,epoch+1,text='x'*257))
        return events

    def activity_ports(self, issue=None, epoch=0):
        events=self.reference_events(issue,epoch)
        @contextmanager
        def profile(**kwargs):
            yield types.SimpleNamespace(profiler=types.SimpleNamespace(kineto_results=types.SimpleNamespace(events=lambda:events)))
        @contextmanager
        def record_function(name): yield
        torch=fixture.torch_double()
        torch.profiler=types.SimpleNamespace(ProfilerActivity=types.SimpleNamespace(CPU='cpu',CUDA='gpu'),
            supported_activities=lambda:['cpu'] if issue=='unsupported' else ['cpu','gpu'], profile=profile, record_function=record_function)
        return torch

    def observation_ports(self, calls, issue=None, epoch=0):
        ports=AuditTests().ports(calls)
        ports['torch']=self.activity_ports(issue,epoch)
        ports['input_fingerprinter']=lambda inputs,torch:('sha256:'+'f'*64,[{'name':'gpu','shape':[1],'dtype':'float32','device':'cuda'}])
        return ports

    def test_reference_gpu_same_name_annotations_are_not_cpu_owners_or_kernels(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root,env,args,task,expected,config=self.reference_fixture(directory)
            calls=[];result=audit.observe(config,runner,**self.observation_ports(calls,'gpu-annotations'))
            self.assertEqual(result['status'],'completed',result)
            activity=result['deviceActivity'];raw=activity['rawSnapshot']
            self.assertEqual(len(activity['annotations']),4)
            self.assertEqual(len(activity['gpuAnnotations']),4)
            self.assertEqual(len(activity['deviceEvents']),4)
            self.assertEqual(len(activity['correlations']),4)
            self.assertTrue(all(row['eventClass']=='device_annotation' for row in activity['gpuAnnotations']))
            self.assertEqual([row['name'] for row in activity['gpuAnnotations']],[row['name'] for row in activity['annotations']])
            self.assertTrue(all(row['name']=='ordinary_torch_kernel' for row in activity['deviceEvents']))
            self.assertEqual(raw['schemaVersion'],'operator-studio.kineto-raw-events/v1')
            self.assertEqual((raw['maxEvents'],raw['maxBytes']),(4096,2097152))
            self.assertEqual((raw['eventCountSeen'],raw['retainedEvents']),(16,16))
            self.assertTrue(raw['complete']);self.assertFalse(raw['truncated']);self.assertIsNone(raw['truncationReason'])
            self.assertTrue(all(row['readErrors']==[] for row in raw['events']))
            self.assertTrue(all('linked_correlation_id' in row['missingAPIs'] for row in raw['events']))
            self.assertTrue(all(row['linkedCorrelationId'] is None for row in raw['events']))
            kernels=[row for row in raw['events'] if row['name']=='ordinary_torch_kernel']
            self.assertEqual([row['correlationId'] for row in kernels],['1','2','3','4'])
            self.assertTrue(all(row['deviceIndex']=='-1' for row in kernels))
            audit.validate_reference_receipt(result,task,config)

    def test_reference_unknown_or_missing_cpu_type_preserves_all_raw_events(self):
        for issue in ('no-cpu','unknown-owned','conflict-owned','unknown-other','read-error','units','api','correlation','clock'):
            with self.subTest(issue=issue),tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root,env,args,task,expected,config=self.reference_fixture(directory)
                calls=[];result=audit.observe(config,runner,**self.observation_ports(calls,issue))
                self.assertEqual(result['status'],'unknown',result)
                self.assertEqual(result['error']['code'],'METAX_MEASUREMENT_AUDIT_ACTIVITY_UNAVAILABLE')
                self.assertEqual(len(result['samples']),28);self.assertEqual(len(calls),38)
                self.assertFalse(result['usableForOptimization'])
                raw=result['deviceActivity']['rawSnapshot'];count=len(self.reference_events(issue))
                self.assertEqual((raw['eventCountSeen'],raw['retainedEvents'],len(raw['events'])),(count,count,count))
                self.assertFalse(raw['truncated']);self.assertIsNone(raw['truncationReason'])
                self.assertEqual(raw['complete'],issue!='read-error')
                self.assertEqual([row['ordinal'] for row in raw['events']],list(range(count)))
                if issue=='no-cpu':
                    self.assertTrue(all(row['deviceType']['name']=='CUDA' for row in raw['events'] if row['name'].startswith('operator_studio.')))
                if issue.startswith('unknown'):
                    self.assertTrue(any(row['deviceType']['name']=='AlienDevice' for row in raw['events']))
                if issue=='conflict-owned':
                    self.assertTrue(any(row['deviceType']['name']=='CPU' and row['deviceType']['text']=='DeviceType.CUDA' for row in raw['events']))
                if issue=='read-error':
                    self.assertIn('fixture getter failed',' '.join(raw['events'][-1]['readErrors']))
                audit.validate_reference_receipt(result,task,config)

    def test_reference_unrelated_cpu_markers_do_not_relax_owned_or_api_timing(self):
        for issue in ('unrelated-zero','unrelated-missing','owned-zero','api-zero'):
            with self.subTest(issue=issue),tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root,env,args,task,expected,config=self.reference_fixture(directory)
                events=self.reference_events()
                if issue.startswith('unrelated'):
                    marker=copy.copy(events[0]);marker.name=lambda:'aten::ordinary_cpu_marker'
                    marker.end_ns=marker.start_ns
                    if issue=='unrelated-missing':
                        del marker.start_ns;del marker.end_ns
                    events.append(marker)
                else:
                    measured=events[0 if issue=='owned-zero' else 1]
                    measured.end_ns=measured.start_ns
                calls=[]
                with patch.object(self,'reference_events',return_value=events):
                    result=audit.observe(config,runner,**self.observation_ports(calls))
                unrelated=issue.startswith('unrelated')
                self.assertEqual(result['status'],'completed' if unrelated else 'unknown',result)
                self.assertEqual(len(result['samples']),28);self.assertEqual(len(calls),38)
                self.assertFalse(result['usableForOptimization'])
                activity=result['deviceActivity'];raw=activity['rawSnapshot']
                self.assertEqual((raw['eventCountSeen'],raw['retainedEvents'],len(raw['events'])),(len(events),)*3)
                self.assertTrue(raw['complete']);self.assertFalse(raw['truncated'])
                self.assertTrue(all(row['readErrors']==[] for row in raw['events']))
                if unrelated:
                    retained=raw['events'][-1]
                    self.assertEqual(retained['name'],'aten::ordinary_cpu_marker')
                    self.assertEqual(retained['deviceType']['name'],'CPU')
                    if issue=='unrelated-zero':
                        self.assertEqual((retained['startNs'],retained['endNs']),('0','0'))
                    else:
                        self.assertIsNone(retained['startNs']);self.assertIsNone(retained['endNs'])
                        self.assertIn('start_ns',retained['missingAPIs']);self.assertIn('end_ns',retained['missingAPIs'])
                    self.assertEqual([len(activity[key]) for key in ('annotations','runtimeApis','deviceEvents','correlations')],[4]*4)
                    self.assertFalse(any(row['name']=='aten::ordinary_cpu_marker' for key in ('annotations','runtimeApis','deviceEvents','gpuAnnotations') for row in activity[key]))
                else:
                    self.assertEqual(result['error']['code'],'METAX_MEASUREMENT_AUDIT_ACTIVITY_UNAVAILABLE')
                    retained=raw['events'][0 if issue=='owned-zero' else 1]
                    self.assertEqual(retained['startNs'],retained['endNs'])
                audit.validate_reference_receipt(result,task,config)

    def test_reference_raw_snapshot_limits_never_turn_partial_capture_into_success(self):
        for issue,reason in (('event-limit','event_limit'),('byte-limit','byte_limit'),('name-limit','field_limit'),('enum-limit','field_limit')):
            with self.subTest(issue=issue),tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root,env,args,task,expected,config=self.reference_fixture(directory)
                calls=[];result=audit.observe(config,runner,**self.observation_ports(calls,issue))
                self.assertEqual(result['status'],'unknown',result)
                self.assertEqual(len(calls),38)
                raw=result['deviceActivity']['rawSnapshot']
                self.assertFalse(raw['complete']);self.assertTrue(raw['truncated'])
                self.assertEqual(raw['truncationReason'],reason)
                self.assertLessEqual(raw['retainedEvents'],4096)
                self.assertEqual(raw['retainedEvents'],len(raw['events']))
                encoded=json.dumps(raw['events'],ensure_ascii=True,separators=(',',':')).encode('utf-8')
                self.assertEqual(raw['retainedBytes'],len(encoded));self.assertLessEqual(len(encoded),2097152)
                self.assertTrue(all(len(row['name'] or '')<=4096 for row in raw['events']))
                self.assertTrue(all(len(row['deviceType']['text'] or '')<=256 for row in raw['events']))
                if issue=='event-limit':self.assertEqual((raw['eventCountSeen'],raw['retainedEvents']),(4097,4096))
                audit.validate_reference_receipt(result,task,config)

    def test_reference_epoch_nanoseconds_survive_real_node_json_round_trip(self):
        # Odd epoch-scale nanoseconds deliberately cannot be represented exactly by JS Number.
        epoch=1761466867217938921
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root,env,args,task,expected,config=self.reference_fixture(directory)
            ticks=iter(range(epoch,epoch+100000,101));calls=[]
            result=audit.observe(config,runner,clock_ns=lambda:next(ticks),**self.observation_ports(calls,'gpu-annotations',epoch))
            self.assertEqual(result['status'],'completed',result)
            self.assertEqual(result['samples'][0]['hostStartNs'],str(epoch))
            self.assertEqual(result['samples'][0]['hostEndNs'],str(epoch+101))
            activity=result['deviceActivity']
            for row in [*result['samples'],*activity['calls']]:
                self.assertIsInstance(row['hostStartNs'],str);self.assertIsInstance(row['hostEndNs'],str)
                self.assertGreater(int(row['hostStartNs']),2**53)
                self.assertEqual(int(row['hostEndNs'])-int(row['hostStartNs']),row['hostCallNs'])
                self.assertIs(type(row['hostCallNs']),int);self.assertLessEqual(row['hostCallNs'],2**53-1)
            for row in [*activity['annotations'],*activity['runtimeApis'],*activity['deviceEvents'],*activity['gpuAnnotations']]:
                self.assertIsInstance(row['startNs'],str);self.assertIsInstance(row['endNs'],str)
                self.assertGreater(int(row['startNs']),2**53)
                self.assertEqual(int(row['endNs'])-int(row['startNs']),row['durationNs'])
                self.assertIs(type(row['durationNs']),int);self.assertLessEqual(row['durationNs'],2**53-1)
            node=shutil.which('node');self.assertIsNotNone(node,'Node is required to verify the production JSON boundary')
            child=subprocess.run([node,'-e',"const fs=require('fs');process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(0,'utf8'))));"],
                input=json.dumps(result),text=True,capture_output=True,timeout=10,check=False)
            self.assertEqual(child.returncode,0,child.stderr)
            received=json.loads(child.stdout)
            self.assertEqual(received,result)
            audit.validate_reference_receipt(received,task,config)

    def test_reference_receipt_rejects_lossy_timestamps_raw_drift_and_unsafe_durations(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root,env,args,task,expected,config=self.reference_fixture(directory)
            epoch=1761466867217938921;ticks=iter(range(epoch,epoch+100000,101))
            result=audit.observe(config,runner,clock_ns=lambda:next(ticks),**self.observation_ports([],'gpu-annotations',epoch))
            audit.validate_reference_receipt(result,task,config)
            for issue in ('numeric-host','leading-zero','exponent','negative','fraction','unsafe-host','unsafe-device',
                          'raw-drop','raw-incomplete','raw-type','raw-time','gpu-class','gpu-as-kernel'):
                with self.subTest(issue=issue):
                    altered=copy.deepcopy(result);activity=altered['deviceActivity'];sample=altered['samples'][0]
                    if issue=='numeric-host':sample['hostStartNs']=int(sample['hostStartNs'])
                    if issue=='leading-zero':sample['hostStartNs']='0'+sample['hostStartNs']
                    if issue=='exponent':sample['hostStartNs']='1e18'
                    if issue=='negative':sample['hostStartNs']='-1'
                    if issue=='fraction':sample['hostStartNs']+='.'+'0'
                    if issue=='unsafe-host':sample.update(hostCallNs=2**53,hostEndNs=str(int(sample['hostStartNs'])+2**53))
                    if issue=='unsafe-device':
                        row=activity['deviceEvents'][0];row.update(durationNs=2**53,endNs=str(int(row['startNs'])+2**53))
                    if issue=='raw-drop':activity['rawSnapshot']['events'].pop()
                    if issue=='raw-incomplete':activity['rawSnapshot']['complete']=False
                    if issue=='raw-type':activity['rawSnapshot']['events'][0]['deviceType']['name']='AlienDevice'
                    if issue=='raw-time':activity['rawSnapshot']['events'][0]['startNs']=str(epoch+1)
                    if issue=='gpu-class':activity['gpuAnnotations'][0]['eventClass']='kernel'
                    if issue=='gpu-as-kernel':activity['deviceEvents'].append(activity['gpuAnnotations'][0])
                    with self.assertRaises(audit.AuditError):audit.validate_reference_receipt(altered,task,config)

    def test_reference_primary_aa_has_separate_event_host_and_correlated_activity(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root,env,args,task,expected,config=self.reference_fixture(directory)
            calls=[]
            with patch.object(base,'_run_correctness',side_effect=AssertionError('formal correctness forbidden')), patch.object(runner,'benchmark_one',side_effect=AssertionError('formal benchmark forbidden')), patch.object(audit,'TritonLoadWitness',side_effect=AssertionError('ordinary Torch needs no Triton witness')):
                result=audit.observe(config,runner,**self.observation_ports(calls))
            self.assertEqual(result['status'],'completed',result)
            self.assertEqual(len(result['samples']),28)
            self.assertEqual(len(calls),6+28+4)
            self.assertEqual(len({identity for _,identity in calls}),1)
            self.assertEqual([x['role'] for x in result['samples']],list(audit.ORDER)*7)
            self.assertIsNone(result['binding']['sourceRunId'])
            self.assertEqual(result['analysisSource'],task['payload']['analysisSource'])
            self.assertEqual(result['loadedBinary']['status'],'unknown')
            self.assertFalse(result['usableForOptimization'])
            self.assertNotIn('benchmark',result)
            self.assertNotIn('correctness',result)
            self.assertEqual(len(result['deviceActivity']['correlations']),4)
            self.assertTrue(all(x['timeUnit']=='ns' for x in result['deviceActivity']['runtimeApis']))
            self.assertTrue(all('hostSubmit' not in x for x in result['samples']))
            audit.validate_reference_receipt(result,task,config)
            for field in ('source','scope','summary','sample','correlation','units'):
                altered=copy.deepcopy(result)
                if field=='source':altered['analysisSource']['sourceResultDigest']='sha256:'+'0'*64
                if field=='scope':altered['usableForOptimization']=True
                if field=='summary':altered['summary']['candidate']['p50EventUs']+=1
                if field=='sample':altered['samples'][0]['hostCallNs']+=1
                if field=='correlation':altered['deviceActivity']['deviceEvents'][0]['correlationId']=99
                if field=='units':altered['deviceActivity']['runtimeApis'][0]['timeUnit']='us'
                with self.subTest(tamper=field),self.assertRaises(audit.AuditError):audit.validate_reference_receipt(altered,task,config)

    def test_reference_invalid_source_mode_and_original_primary_do_not_execute(self):
        for issue in ('result','sourcePurpose','purpose','mode','plan','profile','source','alias','execution-binding'):
            with self.subTest(issue=issue),tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root,env,args,task,expected,config=self.reference_fixture(directory)
                if issue=='result':task['payload']['analysisSource']['sourceResultDigest']='unknown'
                if issue=='sourcePurpose':task['payload']['analysisSource']['sourcePurpose']='candidate'
                if issue=='purpose':task['payload']['purpose']='candidate'
                if issue=='mode':task['payload'].pop('mode')
                if issue=='plan':task['payload']['diagnosticsPlan']['tools']=['tracer']
                if issue=='profile':config['profile']='small'
                if issue=='source':(root/'run.py').write_text('drift',encoding='utf-8')
                if issue=='alias':config['candidate']=config['oracle']
                if issue=='execution-binding':task['payload']['diagnosticExecutionBinding']['diagnosticEnvironmentDigest']='unknown'
                config['taskInputsDigest']=audit.task_inputs_digest(task);base._write_json_atomic(root/'task.json',task)
                calls=[]
                with self.assertRaises(audit.AuditError):audit.observe(config,runner,**self.observation_ports(calls))
                self.assertEqual(calls,[])

    def test_reference_missing_activity_preserves_unknown_no_retry(self):
        for issue in ('unsupported','units','correlation','clock','api'):
            with self.subTest(issue=issue),tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root,env,args,task,expected,config=self.reference_fixture(directory)
                calls=[];result=audit.observe(config,runner,**self.observation_ports(calls,issue))
                self.assertEqual(result['status'],'unknown')
                self.assertEqual(result['error']['code'],'METAX_MEASUREMENT_AUDIT_ACTIVITY_UNAVAILABLE')
                self.assertEqual(len(result['samples']),28)
                self.assertEqual(len(calls),34 if issue=='unsupported' else 38)
                self.assertFalse(result['usableForOptimization'])
                audit.validate_reference_receipt(result,task,config)

    def test_reference_collection_release_timeout_mock_and_receipt_drift(self):
        for issue in ('success','unknown','timeout','unreleased','drift','mock'):
            with self.subTest(issue=issue),tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root,env,args,task,expected,config=self.reference_fixture(directory)
                collector=runner._diagnostics_module().Collector(task,root,root/'run.py',root/'oracle.py',{},base._write_json_atomic)
                calls=[]
                def execute(argv,cwd,stdout,stderr,timeout):
                    self.assertTrue(0<timeout<=45);calls.append('observer')
                    cfg=audit.load(argv[-1]);r=audit.observe(cfg,runner,**self.observation_ports([], 'unsupported' if issue=='unknown' else None))
                    if issue=='drift':r['analysisSource']['sourceResultDigest']='sha256:'+'0'*64;base._write_json_atomic(Path(cfg['receipt']),r)
                    return {'exitCode':0,'timedOut':issue=='timeout','resourceRelease':{'confirmed':issue!='unreleased'}}
                if issue=='mock':env[base.DIAGNOSTICS_MODE_ENV]='mock'
                with patch.dict(os.environ,env):result=audit.collect(task,root,root/'run.py',root/'oracle.py',expected,collector,runner,execute=execute)
                self.assertFalse(result['usableForOptimization'])
                self.assertFalse(result['publishable'])
                if issue=='success':self.assertEqual(result['status'],'completed',result)
                elif issue=='unknown':self.assertEqual(result['status'],'unknown')
                else:self.assertEqual(result['status'],'timeout' if issue=='timeout' else 'failed')
                if issue=='mock':self.assertEqual(calls,[])
                if issue=='unreleased':self.assertEqual(result['error']['code'],'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED')


class TritonWitnessTests(unittest.TestCase):
    """Real witness code, synthetic loader/function handles; no driver imports."""

    def ports(self, root):
        calls = []
        class Compiled:
            launch_enter_hook = None
            launch_exit_hook = None
        def load_binary(name, binary, shared, device):
            calls.append((name, binary, shared, device))
            return ('fixture-module', 100 + len(calls), 16, 0)
        utils = types.SimpleNamespace(load_binary=load_binary)
        class Jit:
            def __init__(inner, role):
                namespace = {}
                exec(compile('def kernel_fixture(): return None\n', str(root / (role + '.py')), 'exec'), namespace)
                inner.fn, inner.src = namespace['kernel_fixture'], 'CPU fixture kernel source ' + role
                inner.starting_line_number = 1
                inner.role, inner.compiled = role, None
            def run(inner, *args, **kwargs):
                if inner.compiled is None:
                    binary = ('CPU fixture binary ' + inner.role).encode()
                    handle = utils.load_binary('_same_symbol_name', binary, 0, 0)[1]
                    inner.compiled = types.SimpleNamespace(function=handle, kernel=binary,
                        hash='fixture-compiled-hash-' + inner.role,
                        src=types.SimpleNamespace(signature={'0': '*fp32'}, constants={'BLOCK': 64}),
                        metadata={'num_warps': 1}, asm={'ttir': 'fixture IR ' + inner.role})
                metadata = {'function': inner.compiled.function, 'stream': 7, 'name': '_same_symbol_name'}
                if Compiled.launch_enter_hook is not None: Compiled.launch_enter_hook(metadata)
                if Compiled.launch_exit_hook is not None: Compiled.launch_exit_hook(metadata)
                return inner.compiled
        implementations = {role: Jit(role) for role in ('comparison', 'candidate')}
        ticks = iter(range(0, 1000000, 100))
        witness = audit.TritonLoadWitness(source_paths={role: root / (role + '.py') for role in implementations},
            clock_ns=lambda: next(ticks), ports={'utils': utils, 'jit_class': Jit, 'compiled_class': Compiled})
        def function(role):
            def invoke(inputs):
                implementations[role].run()
                return fixture.DeviceTensorDouble()
            return invoke
        return witness, implementations, function, utils, Jit, Compiled, calls

    def test_actual_loaded_function_not_symbol_name_binds_roles_and_hashes_before_sampling(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root = Path(directory)
            witness, implementations, function, utils, jit, compiled, loads = self.ports(root)
            original_loader, original_run = utils.load_binary, jit.run
            phases = []
            original_sha = hashlib.sha256
            def hashed(value):
                phases.append(witness.active['phase'] if witness.active else 'outside')
                return original_sha(value)
            with patch.object(audit.hashlib, 'sha256', side_effect=hashed), witness:
                for role in ('comparison', 'candidate'):
                    witness.invoke(role, 'small', 'warmup', 0, function(role), {})
                hash_count = len(phases)
                observations = []
                for role in ('comparison', 'candidate', 'candidate', 'comparison'):
                    output, launched = witness.invoke(role, 'small', 'sample', len(observations), function(role), {})
                    observations.append(launched[0])
                self.assertEqual(len(phases), hash_count, 'sampling must not hash binary/source/IR again')
                records = witness.records()
                self.assertEqual([row['name'] for row in records], ['_same_symbol_name'] * 2)
                self.assertNotEqual(records[0]['function'], records[1]['function'])
                self.assertNotEqual(records[0]['binarySha256'], records[1]['binarySha256'])
                by_function = {row['function']: row for row in records}
                for observed in observations:
                    row = by_function[observed['function']]
                    self.assertEqual(row['loadId'], observed['loadId'])
                    self.assertEqual([binding['role'] for binding in row['bindings']], [observed['role']])
                    self.assertEqual(observed['stream'], '7')
                    self.assertEqual(observed['hostSubmitNs'], 100)
                self.assertTrue(phases)
                self.assertTrue(all(phase == 'warmup' for phase in phases))
            self.assertIs(utils.load_binary, original_loader)
            self.assertIs(jit.run, original_run)
            self.assertIsNone(compiled.launch_enter_hook); self.assertIsNone(compiled.launch_exit_hook)

    def test_load_only_capture_restores_ports_before_formal_then_binds_same_cached_kernel(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            witness, implementations, function, utils, jit, compiled, loads = self.ports(Path(directory))
            original_loader, original_run = utils.load_binary, jit.run
            with witness.capture_loads():
                self.assertIs(jit.run, original_run)
                self.assertIsNone(compiled.launch_enter_hook)
                self.assertIsNone(compiled.launch_exit_hook)
                kernel = implementations['candidate'].run()
            self.assertFalse(witness.load_capture_active)
            self.assertIs(utils.load_binary, original_loader)
            self.assertIs(jit.run, original_run)
            # This stands for the uninstrumented sampler: all methods/hooks are
            # original, and it returns the exact same compiled object.
            self.assertIs(implementations['candidate'].run(), kernel)
            with witness:
                witness.invoke('candidate', 'primary', 'warmup', 0, function('candidate'), {})
                _, launches = witness.invoke('candidate', 'primary', 'sample', 1, function('candidate'), {})
            self.assertEqual(len(loads), 1)
            self.assertEqual(launches[0]['function'], str(kernel.function))
            self.assertEqual(witness.records()[0]['binarySha256'], 'sha256:' + hashlib.sha256(kernel.kernel).hexdigest())
            self.assertIs(utils.load_binary, original_loader)
            self.assertIs(jit.run, original_run)

    def test_load_only_observation_error_cannot_change_loader_return_or_original_exception(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            witness, _, _, utils, jit, compiled, _ = self.ports(Path(directory))
            original_run = jit.run
            returned = ('fixture-module', None, 16, 0)
            utils.load_binary = lambda *args: returned
            with witness.capture_loads():
                self.assertIs(utils.load_binary('fixture', b'bytes', 0, 0), returned)
            self.assertTrue(witness.load_capture_errors)
            original_error = RuntimeError('original driver error')
            def raising(*args): raise original_error
            utils.load_binary = raising
            with self.assertRaises(RuntimeError) as failure:
                with witness.capture_loads():
                    utils.load_binary('fixture', b'bytes', 0, 0)
            self.assertIs(failure.exception, original_error)
            self.assertIs(utils.load_binary, raising)
            self.assertIs(jit.run, original_run)
            self.assertIsNone(compiled.launch_enter_hook)
            self.assertIsNone(compiled.launch_exit_hook)
            existing_hook = lambda metadata: None
            compiled.launch_enter_hook = existing_hook
            with self.assertRaises(audit.AuditError):
                with witness.capture_loads():
                    raise AssertionError('conflicting hook must refuse before entering')
            self.assertIs(compiled.launch_enter_hook, existing_hook)
            self.assertIs(utils.load_binary, raising)

    def test_unregistered_or_foreign_function_and_empty_launch_fail_without_success(self):
        for issue in ('unregistered', 'foreign', 'empty'):
            with self.subTest(issue=issue), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root = Path(directory)
                witness, implementations, function, utils, jit, compiled, loads = self.ports(root)
                with witness:
                    if issue != 'unregistered':
                        witness.invoke('comparison', 'small', 'warmup', 0, function('comparison'), {})
                        witness.invoke('candidate', 'small', 'warmup', 0, function('candidate'), {})
                    def unregistered(inputs):
                        metadata = {'function': 999, 'stream': 7, 'name': '_same_symbol_name'}
                        compiled.launch_enter_hook(metadata)
                    if issue == 'foreign':
                        implementations['candidate'].compiled = implementations['comparison'].compiled
                    chosen = unregistered if issue == 'unregistered' else (lambda inputs: 1) if issue == 'empty' else function('candidate')
                    with self.assertRaises(audit.AuditError):
                        witness.invoke('candidate', 'small', 'sample', 1, chosen, {})

    def test_new_binary_load_is_refused_before_loader_or_hash_inside_scored_call(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root = Path(directory)
            witness, implementations, function, utils, jit, compiled, loads = self.ports(root)
            with witness:
                witness.invoke('comparison', 'small', 'warmup', 0, function('comparison'), {})
                count = len(loads)
                def late_load(inputs):
                    try: utils.load_binary('_same_symbol_name', b'new fixture binary', 0, 0)
                    except audit.AuditError: pass  # Swallowing refusal cannot turn into success.
                    return fixture.DeviceTensorDouble()
                with patch.object(audit.hashlib, 'sha256', side_effect=AssertionError('hash inside scored call')):
                    with self.assertRaises(audit.AuditError) as failure:
                        witness.invoke('comparison', 'small', 'sample', 1, late_load, {})
                self.assertEqual(failure.exception.code, 'METAX_MEASUREMENT_AUDIT_LATE_LOAD')
                self.assertEqual(len(loads), count)

    def test_binary_argument_source_and_return_handle_conflicts_fail_closed(self):
        for issue in ('binary', 'source', 'handle', 'hook'):
            with self.subTest(issue=issue), tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
                root = Path(directory)
                witness, implementations, function, utils, jit, compiled, loads = self.ports(root)
                if issue == 'handle': utils.load_binary = lambda *args: ('fixture-module', None, 16, 0)
                if issue == 'hook': compiled.launch_enter_hook = lambda metadata: None
                if issue == 'source':
                    namespace = {}
                    exec(compile('def kernel_fixture(): return None\n', str(root / 'foreign.py'), 'exec'), namespace)
                    implementations['candidate'].fn = namespace['kernel_fixture']
                if issue == 'binary':
                    original_run = jit.run
                    def altered(instance, *args, **kwargs):
                        kernel = original_run(instance, *args, **kwargs)
                        kernel.kernel = b'not the loaded fixture bytes'
                        return kernel
                    jit.run = altered
                with self.assertRaises(audit.AuditError):
                    with witness:
                        witness.invoke('candidate', 'small', 'warmup', 0, function('candidate'), {})


if __name__ == '__main__':
    unittest.main()
