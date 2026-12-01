"""CPU replay of retained real diagnostics and failure/ownership checks."""
import datetime, hashlib, importlib.util, json, os, shutil, sys, tempfile, time, types, unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch
ROOT = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).with_name('fixtures')
# Exact owned 748-byte failed Softmax report; CPU fixture, never new live evidence.
REAL_SPLIT_BYTES = b'{\n  "perfList": {\n    "ISU": [\n      [\n        1,\n        "AP_PERF_WAVES"\n      ],\n      [\n        43,\n        "AP_PERF_INST_CYCLES_MMA"\n      ],\n      [\n        89,\n        "AP_PERF_ISU_AP_BUSY"\n      ]\n    ],\n    "CE": [\n      [\n        2,\n        "CE_PERF_BUSY_CYCLES"\n      ]\n    ]\n  },\n  "action": "config,disable,read_dump,enable,kernel_collect",\n  "conditions": {\n    "kernelnames": [\n      "_row_softmax_kernel",\n      "void cunn_SoftMaxForward_opt_no_shm_nd<4",\n      " 4",\n      " 2",\n      " float",\n      " float",\n      " float",\n      " false>(float*",\n      " float*",\n      " int",\n      " float",\n      " int)"\n    ],\n    "include": true,\n    "is_perkernel": true,\n    "is_multi_device": false,\n    "profile_from_start": true\n  }\n}'

spec = importlib.util.spec_from_file_location('diag_test', ROOT/'tools/metax-c500/diagnostics.py')
d = importlib.util.module_from_spec(spec); spec.loader.exec_module(d)
def write(file,value): Path(file).write_text(json.dumps(value),encoding='utf-8')
def cpu_markers(calls=None):
 witness={'schemaVersion':d.MARKER_SCHEMA,'markerNames':dict(d.MARKER_NAMES),
  'launchCounts':{key:0 for key in d.MARKER_NAMES},'compiledNames':{key:[] for key in d.MARKER_NAMES},
  'scratchScope':'host-owned-separate-128-fp32-buffer','adapterSourceDigest':d.digest(d.__file__)}
 def launch(phase):
  for _ in range(d.MARKER_LAUNCH_COUNTS[phase]):
   if calls is not None: calls.extend([phase,'marker-sync'])
   witness['launchCounts'][phase]+=1;witness['compiledNames'][phase].append(d.MARKER_NAMES[phase])
 return {'launch':launch,'witness':witness}
class OwnedProcesses(unittest.TestCase):
    """Explicit CPU ownership doubles; no actual subprocess or signal is issued."""
    def owned(self, mode):
        clock, census_calls, sent = [0.0], [0], []
        normal_exit = mode in ('success', 'descendant-live', 'descendant-unknown', 'descendant-zombie')
        class Child:
            pid = 200
            returncode = 0 if normal_exit else None
            def poll(self): return self.returncode
            def send_signal(self, sig):
                sent.append(('direct-child', self.pid, sig))
                if mode == 'signal-denied': raise PermissionError('CPU signal fixture')
                self.returncode = -sig
            def wait(self, timeout):
                if self.returncode is None:
                    clock[0] += timeout
                    raise d.subprocess.TimeoutExpired(['CPU-fixture'], timeout)
                return self.returncode
        child = Child()
        def census():
            census_calls[0] += 1
            rows = {100: (1, 'owner', 'R'), 101: (100, 'pre-existing', 'S'), 102: (101, 'old-subtree', 'S')}
            if census_calls[0] > 1:
                rows[103] = (101, 'new-in-old-subtree', 'S')
                if mode != 'missing-direct':
                    rows[200] = (100, 'child', 'Z' if mode == 'leader-zombie' or child.returncode is not None else 'S')
                if mode.startswith('descendant-') and (mode != 'descendant-unknown' or census_calls[0] == 2):
                    rows[201] = (100, 'descendant', 'Z' if mode == 'descendant-zombie' else 'S')
            return rows
        def identity(pid, ticks, snapshot):
            row = snapshot.get(pid)
            if row is None: return {'status': 'unknown', 'state': None, 'error': 'PermissionError'}
            return {'status': 'matching' if row[1] == ticks else 'replaced', 'state': row[2]}
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory, ExitStack() as stack:
            stack.enter_context(patch.object(d, 'process_snapshot', side_effect=census))
            stack.enter_context(patch.object(d, '_owned_identity', side_effect=identity, create=True))
            stack.enter_context(patch.object(d.os, 'getpid', return_value=100))
            stack.enter_context(patch.object(d.os, 'kill', side_effect=lambda pid, sig: sent.append(('descendant', pid, sig))))
            stack.enter_context(patch.object(d.os, 'waitpid', return_value=(0, 0), create=True))
            stack.enter_context(patch.object(d.os, 'WNOHANG', 1, create=True))
            stack.enter_context(patch.object(d.subprocess, 'Popen', return_value=child))
            stack.enter_context(patch.object(d.time, 'monotonic', side_effect=lambda: clock[0]))
            stack.enter_context(patch.object(d.time, 'sleep', side_effect=lambda seconds: clock.__setitem__(0, clock[0] + seconds)))
            stack.enter_context(patch.object(d, 'signal', types.SimpleNamespace(SIGTERM=15, SIGKILL=9,
                Signals=lambda sig: types.SimpleNamespace(name={15:'SIGTERM', 9:'SIGKILL'}[sig]))))
            result = d._run_owned_subreaper(['CPU-fixture'], directory, Path(directory)/'stdout', Path(directory)/'stderr', .1)
        self.assertTrue(all(pid not in (100, 101, 102, 103) for _, pid, _ in sent), sent)
        return result, sent

    def test_missing_direct_child_is_signalled_and_waited(self):
        result, sent = self.owned('missing-direct')
        self.assertEqual(sent, [('direct-child', 200, 15)])
        self.assertTrue(result['resourceRelease']['confirmed'])
        direct = result['processEvidence']['directChild']
        self.assertIsNone(direct['startTicks'])
        self.assertIsNone(direct['firstObservedState'])
        self.assertEqual(direct['wait'], {'status':'exited', 'exitCode':-15})

    def test_zombie_leader_without_exit_is_signalled_and_waited(self):
        result, sent = self.owned('leader-zombie')
        self.assertEqual(sent, [('direct-child', 200, 15)])
        self.assertTrue(result['resourceRelease']['confirmed'])
        direct = result['processEvidence']['directChild']
        self.assertEqual((direct['startTicks'], direct['firstObservedState'], direct['lastObservedState']), ('child', 'Z', 'Z'))
        self.assertEqual(direct['wait']['status'], 'exited')

    def test_success_and_ordinary_timeout_keep_exit_evidence(self):
        for mode, code, timed_out in [('success', 0, False), ('timeout', -15, True)]:
            with self.subTest(mode=mode):
                result, sent = self.owned(mode)
                self.assertEqual((result['exitCode'], result['timedOut']), (code, timed_out))
                self.assertTrue(result['resourceRelease']['confirmed'])
                self.assertEqual(result['processEvidence']['remainingDescendants'], [])
                self.assertEqual(len(sent), int(timed_out))

    def test_remaining_or_unknown_descendants_keep_release_blocked(self):
        for mode in ('descendant-live', 'descendant-unknown', 'descendant-zombie'):
            with self.subTest(mode=mode):
                result, sent = self.owned(mode)
                self.assertFalse(result['resourceRelease']['confirmed'])
                remaining = result['processEvidence']['remainingDescendants']
                self.assertEqual([item['pid'] for item in remaining], [201])
                self.assertEqual(result['processEvidence']['directChild']['wait']['status'], 'exited')
                self.assertEqual(len(sent), 0 if mode == 'descendant-unknown' else 2)
                if mode == 'descendant-unknown': self.assertEqual(remaining[0]['status'], 'unknown')

    def test_signal_error_and_wait_timeout_are_not_release(self):
        result, _ = self.owned('signal-denied')
        self.assertFalse(result['resourceRelease']['confirmed'])
        self.assertIsNone(result['exitCode'])
        self.assertEqual(result['processEvidence']['directChild']['wait']['status'], 'timeout')
        self.assertEqual([row['outcome'] for row in result['processEvidence']['signals']], ['error', 'error'])

    def test_unreadable_identity_is_unknown_not_gone(self):
        with patch.object(Path, 'read_text', side_effect=PermissionError('CPU identity fixture')):
            self.assertEqual(d._owned_identity(201, 'owned', {})['status'], 'unknown')
        with patch.object(Path, 'read_text', side_effect=FileNotFoundError()):
            self.assertEqual(d._owned_identity(201, 'owned', {})['status'], 'gone')
        self.assertEqual(d._owned_identity(201, 'owned', {201:(100, 'another-process', 'S')})['status'], 'replaced')


class Diagnostics(unittest.TestCase):
 def setUp(self):
  self.temporary=tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500'); self.addCleanup(self.temporary.cleanup); self.root=Path(self.temporary.name)
  for name in ('candidate.py','oracle.py'): (self.root/name).write_text('# CPU fixture',encoding='utf-8')
  self.task={'deadlineAt':(datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(minutes=5)).isoformat(),'payload':{'tracer':{'enabled':True},'profiler':{'enabled':True},'diagnosticsPlan':{'schemaVersion':'operator-studio.diagnostic-plan/v1','policy':'on-demand','reason':'fixture','profile':'primary','tools':['tracer','profiler'],'budgetMs':180000}}}
  self.calls=[]; self.fault=None
  self.collector=d.Collector(self.task,self.root,self.root/'candidate.py',self.root/'oracle.py',{'testDouble':True},write,execute=self.execute)
 def execute(self,argv,cwd,out,err,timeout):
  self.calls.append(argv); out,err,cwd=Path(out),Path(err),Path(cwd); err.write_text('',encoding='utf-8')
  result={'exitCode':0,'durationMs':10,'timedOut':False,'resourceRelease':{'confirmed':True}}
  if argv[-1]=='--help':
   shutil.copyfile(FIXTURES/('mcProfiler-help.txt' if out.name=='capability.stdout.txt' else 'mcTracer-help.txt'),out)
   if self.fault=='missing-custom-help' and out.name=='capability.stdout.txt': out.write_text(out.read_text().replace('--custom','--unsupported-control'),encoding='utf-8')
   return result
  if argv[-1]=='version':
   shutil.copyfile(FIXTURES/'mcProfiler-version.txt',out)
   if self.fault=='unknown-version': out.write_text(out.read_text().replace('3.8.1.4','9.9.9.9'),encoding='utf-8')
   return result
  if self.fault=='fatal': out.write_text('[FATAL] failed to collect',encoding='utf-8'); return result
  if self.fault=='timeout': out.write_text('',encoding='utf-8'); return {**result,'timedOut':True,'exitCode':-15}
  config=d.load_json(cwd/'target.json')
  roles=['candidate','baseline'] if config['role']=='combined' else [config['role']]
  controlled=config.get('phaseControl')=='mcprofiler-custom-runtime-api'
  control={'start':lambda:0,'stop':lambda:0,'witness':{'libraryPath':'CPU-fixture-not-hardware','headerSha256':'sha256:'+'c'*64,'symbols':['mcProfilerStart','mcProfilerStop']}} if controlled else None
  paired_trace=config.get('traceMarkers') and config['role']=='combined'
  if paired_trace:
   phases={}
   for role in roles:phases.update(d.observe_workload([(role,lambda inputs:None)],{},lambda:None,markers=cpu_markers()))
  else:phases=d.observe_workload([(role,lambda inputs:None) for role in roles],{},lambda:None,control,cpu_markers() if controlled or config.get('traceMarkers') else None)
  if self.fault=='missing-phase': phases={}
  fingerprint='sha256:'+('b'*64 if self.fault=='input-mismatch' and config['role']=='baseline' else 'a'*64)
  receipt={'candidateDigest':config['candidateDigest'],'oracleDigest':config['oracleDigest'],'profile':config['profile'],'role':config['role'],'inputFingerprint':fingerprint,'rolePhaseEvidence':phases,'inputs':[{'name':'a','shape':[512,512],'dtype':'torch.float32'}]}
  if paired_trace:
   receipt.update(traceRoleOrder=roles,roleInputFingerprints={role:fingerprint for role in roles},roleSourceDigests={'candidate':config['candidateDigest'],'baseline':config['oracleDigest']})
   if self.fault=='input-mismatch':receipt['roleInputFingerprints']['baseline']='sha256:'+'b'*64
   if self.fault=='role-source-mismatch':receipt['roleSourceDigests']['baseline']='sha256:'+'f'*64
   if self.fault=='role-order-mismatch':receipt['traceRoleOrder']=list(reversed(roles))
   if self.fault=='role-phase-missing':receipt['rolePhaseEvidence'].pop('baseline')
  write(cwd/'target-receipt.json',receipt)
  if '--odname' in argv:
   (cwd/'trace').mkdir(); trace=d.load_json(FIXTURES/'trace.json')
   # Original retained setup/resource rows remain outside synthetic marker
   # windows. This is a CPU future-invocation double, never fresh hardware.
   rows=[event for event in trace['traceEvents'] if isinstance(event.get('args',{}).get('mem'),dict)]
   origin=max(event['ts'] for event in rows)+1000000;extra=[]
   def append_kernel(name):
    event=d.copy.deepcopy(rows[0]);event.update(name=name,ts=origin+len(extra)*1000000);event['args']['name']=name;extra.append(event)
   for role in roles:
    if role=='baseline' and self.fault=='trace-role-missing':continue
    for phase in ('before_range','inside_range'):
     for index in range(d.MARKER_LAUNCH_COUNTS[phase]):
      if not (role=='baseline' and self.fault=='trace-baseline-marker-missing' and phase=='before_range' and index==0):append_kernel(d.MARKER_NAMES[phase])
    name=rows[0]['name']
    if role=='baseline' and self.fault!='same-kernel':name='void native_reduce<float, float>(float*, int)' if self.fault=='native-baseline' else '_baseline_kernel'
    for _ in range(5):append_kernel(name)
    for _ in range(4):append_kernel(d.MARKER_NAMES['after_range'])
   trace['traceEvents'].extend(extra)
   if self.fault=='trace-marker-missing':trace['traceEvents'].remove(extra[0])
   if self.fault=='trace-adapter-mismatch':
    receipt=d.load_json(cwd/'target-receipt.json');receipt['rolePhaseEvidence'][roles[-1]]['markerWitness']['adapterSourceDigest']='sha256:'+'f'*64;write(cwd/'target-receipt.json',receipt)
   file=cwd/('trace/'+config['role']+'-123.json');write(file,trace)
   if self.fault=='stale': os.utime(file,(1,1))
   out.write_text('done',encoding='utf-8')
  else:
   output=self.root/('global-'+str(len(self.calls)));output.mkdir();case=argv[argv.index('--casename')+1];write(output/(case+'.json'),{'fixture':True})
   names=argv[argv.index('--kernelnames')+1:argv.index('--counts')]
   workload_names=[name for name in names if name not in d.MARKER_NAMES.values()]
   report_names=['_row_softmax_kernel'] if self.fault=='real-selector-split' else workload_names+[d.MARKER_NAMES['inside_range']]*3
   if self.fault=='marker-before': report_names.append(d.MARKER_NAMES['before_range'])
   if self.fault=='marker-after': report_names.append(d.MARKER_NAMES['after_range'])
   if self.fault=='marker-missing': report_names=report_names[:-1]
   if self.fault=='marker-extra': report_names.append(d.MARKER_NAMES['inside_range'])
   for index,kernel in enumerate(report_names,1):
    shutil.copyfile(FIXTURES/'1__gemm_kernel_dumped_result.json',output/(str(index)+'_'+kernel+'_dumped_result.json'))
    shutil.copyfile(FIXTURES/'1__gemm_kernel.txt.json',output/(str(index)+'_'+kernel+'.txt.json'))
    if self.fault in ('thousands-display','display-mismatch') and kernel in workload_names:
     display=output/(str(index)+'_'+kernel+'.txt.json');shown=d.load_json(display);shown['Occupancy'][0]['value']='2,048.0';write(display,shown)
     if self.fault=='thousands-display':
      raw_file=output/(str(index)+'_'+kernel+'_dumped_result.json');raw_value=d.load_json(raw_file);raw_value['Occupancy'][0]['data']=2048.0;write(raw_file,raw_value)
   raw=d.load_json(FIXTURES/'mcProfiler.json');raw['conditions']['kernelnames']=names;raw['conditions']['profile_from_start']=True
   if self.fault=='phase-from-start': raw['conditions']['profile_from_start']=True
   if self.fault=='phase-missing': raw['conditions'].pop('profile_from_start')
   if self.fault=='phase-false-string': raw['conditions']['profile_from_start']='false'
   if self.fault=='real-selector-split': (output/'mcProfiler.json').write_bytes(REAL_SPLIT_BYTES)
   else: write(output/'mcProfiler.json',raw)
   if self.fault in ('wrong-owner','timeout-after-report-wrong-owner'): (output/(case+'.json')).unlink()
   out.write_text('[info] output path is: '+str(output)+'\nperf done, please check report file '+str(output),encoding='utf-8')
   if self.fault in ('timeout-after-report','timeout-after-report-wrong-owner'): return {**result,'timedOut':True,'exitCode':-15}
  return result
 def collect(self,kind):
  with patch.object(d.shutil,'which',return_value='fixture-tool'): return self.collector.collect(kind)
 def test_real_trace_keeps_resources_without_invented_unit(self):
  events=d.parse_trace(FIXTURES/'trace.json');self.assertEqual(len(events),23);self.assertEqual(sum(e['name']=='_gemm_kernel' for e in events),12);self.assertEqual(events[0]['name'],'_gemm_kernel');self.assertEqual(events[0]['args']['mem']['registers_per_thread'],106);self.assertEqual(events[0]['timeUnit'],'unknown');self.assertEqual(events[0]['dur'],34048)
 def test_real_metrics_keep_cycles_distinct_from_time(self):
  metrics={x['name']:x for x in d.parse_profiler(FIXTURES,['_gemm_kernel'])['kernels'][0]['metrics']};self.assertEqual(metrics['Total Cycles']['value'],2372.59);self.assertEqual(metrics['Total Cycles']['unit'],'Kcycles');self.assertEqual(metrics['AP MMA Duty ratio']['unit'],'percent');self.assertAlmostEqual(metrics['AP MMA Duty ratio']['value'],57.491564677023355)
 def test_actual_rms_report_string_thousands_preserves_raw_values_and_units(self):
  # Exact attempt-2 retained producer bytes; CPU replay, never new live evidence.
  retained=(('4__rms_norm_fwd_kernel.txt.json', '19a93b2dcf9801314ca386e3456cb1f8c17e345e596b7419bf3f8773037b95ea', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "1,942.84(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": "2,048.0"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), ('4__rms_norm_fwd_kernel_dumped_result.json', 'd59fc0b7431ffe7507f6a8ce0a53c95243549eb4aee23d6fdc25cb7618bc2646', b'{\n    "Summary": [\n        {\n            "data": 1942.841,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 2048.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'))
  for name,sha,data in retained:
   self.assertEqual(hashlib.sha256(data).hexdigest(),sha);(self.root/name).write_bytes(data)
  metrics={m['name']:m for m in d.parse_profiler(self.root,['_rms_norm_fwd_kernel'])['kernels'][0]['metrics']}
  self.assertEqual((metrics['Achieved waves']['value'],metrics['Achieved waves']['unit'],metrics['Achieved waves']['displayValue']),(2048.0,'count','2,048.0'))
  self.assertEqual((metrics['Total Cycles']['value'],metrics['Total Cycles']['unit']),(1942.841,'Kcycles'))
  self.assertEqual((metrics['AP MMA Duty ratio']['value'],metrics['AP MMA Duty ratio']['unit']),(0.0,'percent'))
 def test_count_display_accepts_only_consistent_numbers_and_grouped_decimals(self):
  raw=d.load_json(FIXTURES/'1__gemm_kernel_dumped_result.json');display=d.load_json(FIXTURES/'1__gemm_kernel.txt.json')
  for shown,value in [(2048,2048.0),(2048.0,2048.0),('2048',2048.0),('2048.0',2048.0),('2,048',2048.0),('2,048.0',2048.0),('1,234,567.00',1234567.0)]:
   with self.subTest(shown=shown):
    raw['Occupancy'][0]['data']=value;display['Occupancy'][0]['value']=shown
    write(self.root/'1__gemm_kernel_dumped_result.json',raw);write(self.root/'1__gemm_kernel.txt.json',display)
    metric=d.parse_profiler(self.root,['_gemm_kernel'])['kernels'][0]['metrics'][1]
    self.assertEqual((metric['value'],metric['unit'],metric['displayValue']),(value,'count',shown))
 def test_display_invalid_unit_format_or_raw_disagreement_fails_closed(self):
  invalid=[('Occupancy',shown,2048.0) for shown in (None,True,'NaN','Infinity','2e3','2,04.0','02,048.0','2,,048.0','2 048.0','2,048.0 count','2,048.0(Kcycles)','2,049.0',2049.0)]
  invalid += [('Occupancy','2,048.0',2048.06),('Occupancy','2,048.00',2048.006),('Occupancy','2,048.0',True),('Occupancy','2,048.0',float('nan')),
   ('Summary','2,372.59(cycles)',2372.59),('Summary','2,372.60(Kcycles)',2372.59),('Summary',2372.59,2372.59),
   ('GPU Throughput Statistics','57.49',57.491564677023355),('GPU Throughput Statistics','57.59%',57.491564677023355)]
  for group,shown,value in invalid:
   with self.subTest(group=group,shown=shown,value=value):
    raw=d.load_json(FIXTURES/'1__gemm_kernel_dumped_result.json');display=d.load_json(FIXTURES/'1__gemm_kernel.txt.json')
    raw[group][0]['data']=value;display[group][0]['value']=shown
    write(self.root/'1__gemm_kernel_dumped_result.json',raw);write(self.root/'1__gemm_kernel.txt.json',display)
    with self.assertRaises(d.DiagnosticError) as failure:d.parse_profiler(self.root,['_gemm_kernel'])
    self.assertEqual(failure.exception.code,'METAX_DIAGNOSTIC_METRIC_INVALID')
 def test_owned_collection_accepts_thousands_display_without_changing_marker_proof(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];self.fault='thousands-display';profile=self.collect('profiler')
  self.assertEqual(profile['status'],'completed',profile)
  context=profile['diagnosticContext'];self.assertTrue(context['warmStateVerified']);self.assertEqual(context['markerRangeVerification']['observedReportCounts'],d.MARKER_REPORT_COUNTS)
  waves=next(m for m in profile['metrics']['kernels'][0]['metrics'] if m['name']=='Achieved waves')
  self.assertEqual((waves['value'],waves['unit']),(2048.0,'count'))
 def test_owned_collection_rejects_display_raw_mismatch_and_keeps_reports(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];self.fault='display-mismatch';profile=self.collect('profiler')
  self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_METRIC_INVALID');self.assertNotIn('metrics',profile)
  self.assertTrue((Path(profile['artifactDir'])/'reports').is_dir());self.assertTrue(profile['resourceRelease']['confirmed'])
 def test_empty_error_wrong_kernel_fail(self):
  write(self.root/'trace.json',{'traceEvents':[]})
  with self.assertRaises(d.DiagnosticError): d.parse_trace(self.root/'trace.json')
  with self.assertRaises(d.DiagnosticError): d.parse_profiler(FIXTURES,['other_kernel'])
  for name in ('1__gemm_kernel_dumped_result.json','1__gemm_kernel.txt.json'): shutil.copyfile(FIXTURES/name,self.root/name)
  file=self.root/'1__gemm_kernel_dumped_result.json';raw=d.load_json(file);raw['Summary'][0]['isError']=True;write(file,raw)
  with self.assertRaises(d.DiagnosticError): d.parse_profiler(self.root,['_gemm_kernel'])
 def test_owned_collection_of_real_reports(self):
  trace=self.collect('tracer');profile=self.collect('profiler');self.assertEqual(trace['status'],'completed',trace);self.assertEqual(profile['status'],'completed',profile);self.assertEqual(len(trace['events']),37);self.assertEqual(profile['metrics']['kernels'][0]['kernelName'],'_gemm_kernel');self.assertEqual(trace['diagnosticContext']['toolVersion'],'3.7.1.5-ef9e10e');self.assertEqual(profile['diagnosticContext']['toolVersion'],'3.8.1.4');self.assertTrue(profile['diagnosticContext']['reportHashes']);argv=profile['command'];self.assertEqual(argv[argv.index('--metrics')+1:],list(d.METRICS));self.assertIn('--per-kernel',argv);self.assertFalse(Path(trace['command'][2]).is_absolute())
 def test_owned_trace_window_admits_only_complete_marker_protocol(self):
  trace=self.collect('tracer');context=trace['diagnosticContext'];window=context['tracePhase']
  self.assertEqual(context['kernelSelection']['policy'],'sample-window-all-dispatch-names')
  self.assertEqual(context['kernelSelection']['names'],['_gemm_kernel'])
  self.assertEqual(window['sampleDispatchCount'],5);self.assertEqual(window['observedCounts'],d.MARKER_LAUNCH_COUNTS)
  self.assertEqual(window['receiptHash'],d.digest(Path(trace['artifactDir'])/'target-receipt.json'))
  self.assertEqual(window['reportSha256'],context['reportHashes'][0]['sha256'])
  self.assertEqual(window['sourceFile'],context['reportHashes'][0]['path']);self.assertTrue(window['sourceFile'].startswith('trace/'))
  self.assertEqual({event['sourceFile'] for event in trace['events']},{window['sourceFile']})
  self.assertEqual(d.load_json(Path(trace['artifactDir'])/window['sourceFile'])['traceEvents'][0].get('phase'),None)
  self.assertEqual(window['adapterSourceDigest'],d.digest(d.__file__))
  self.assertTrue(context['warmStateVerified']);self.assertNotIn('comparisonUsable',trace)
 def test_failed_trace_clears_prior_kernel_selection_without_historical_fallback(self):
  self.assertEqual(self.collect('tracer')['status'],'completed')
  self.assertEqual(self.collector.kernels,['_gemm_kernel'])
  for fault,code in [('trace-marker-missing','METAX_DIAGNOSTIC_TRACE_PHASE_UNKNOWN'),('trace-adapter-mismatch','METAX_DIAGNOSTIC_PHASE_UNWITNESSED')]:
   with self.subTest(fault=fault):
    self.fault=fault;trace=self.collect('tracer')
    self.assertEqual(trace['code'],code,trace);self.assertEqual(trace['diagnosticContext']['tracePhase']['status'],'unknown')
    self.assertFalse(trace['diagnosticContext']['warmStateVerified']);self.assertEqual(self.collector.kernels,[])
    self.assertNotIn('candidate',self.collector.role_kernels);self.assertNotIn('events',trace)
    prior=len(self.calls);self.fault=None;profile=self.collect('profiler')
    self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_KERNEL_UNKNOWN');self.assertFalse(profile['attempted'])
    self.assertFalse(any('perf_exec' in call for call in self.calls[prior:]))
 def test_disabled_absent_plan_never_execute(self):
  self.task['payload']['tracer']['enabled']=False;self.assertEqual(self.collect('tracer')['status'],'not_requested');self.collector.plan={};self.assertEqual(self.collect('profiler')['status'],'not_requested');self.assertEqual(self.calls,[])
 def test_original_deadline_not_renewed(self):
  self.task['payload']['deadline']='2020-01-01T00:00:00Z';self.assertEqual(self.collect('tracer')['code'],'METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT');self.assertEqual(self.calls,[])
 def test_fatal_exit_zero_timeout_stale_rejected(self):
  for fault,code in {'fatal':'METAX_DIAGNOSTIC_EXECUTION_FAILED','timeout':'METAX_DIAGNOSTIC_TIMEOUT','stale':'METAX_DIAGNOSTIC_STALE_REPORT'}.items():
   self.fault=fault;result=self.collect('tracer');self.assertEqual(result['code'],code,result);self.assertNotIn('events',result)
 def test_global_output_needs_unique_casename(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];self.fault='wrong-owner';self.assertEqual(self.collect('profiler')['code'],'METAX_DIAGNOSTIC_STALE_REPORT')
 @unittest.skipUnless(Path('/proc').is_dir(),'Real Linux process ownership check')
 def test_timeout_cleans_actual_child_without_detaching(self):
  script=self.root/'child.py';script.write_text("import subprocess,sys,time,pathlib\np=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)'])\npathlib.Path('pid').write_text(str(p.pid))\ntime.sleep(30)\n",encoding='utf-8');result=d.run_owned([sys.executable,str(script)],self.root,self.root/'out',self.root/'err',.5);self.assertTrue(result['timedOut']);self.assertTrue(result['resourceRelease']['confirmed']);pid=int((self.root/'pid').read_text());snap=d.process_snapshot();self.assertTrue(pid not in snap or snap[pid][2]=='Z')
 def test_metric_subset_is_honored(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];self.collector.plan['metrics']=['AP MMA Duty ratio'];result=self.collect('profiler');self.assertEqual(result['status'],'completed',result);self.assertEqual([x['name'] for x in result['metrics']['kernels'][0]['metrics']],['AP MMA Duty ratio']);self.assertEqual(result['command'][result['command'].index('--metrics')+1:],['AP MMA Duty ratio'])
 @unittest.skipUnless(Path('/proc').is_dir(),'Real Linux fast launcher ownership check')
 def test_fast_launcher_exit_cleans_orphan_child(self):
  script=self.root/'fast.py';script.write_text("import subprocess,sys,pathlib\np=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)'])\npathlib.Path('pid').write_text(str(p.pid))\n",encoding='utf-8');result=d.run_owned([sys.executable,str(script)],self.root,self.root/'out',self.root/'err',5);self.assertFalse(result['timedOut']);self.assertTrue(result['resourceRelease']['confirmed']);pid=int((self.root/'pid').read_text());snap=d.process_snapshot();self.assertTrue(pid not in snap or snap[pid][2]=='Z')
 def test_project_preserves_binding_and_real_parsed_payload(self):
  trace=self.collect('tracer');spec=importlib.util.spec_from_file_location('base_projection',ROOT/'tools/local-c500-runner.py');base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
  binding={'candidateDigest':'candidate','runId':'run','taskId':'task','sourceRunId':'source','semanticDigest':'semantic'};result=d.project('tracer',trace,binding,base._diagnostic_result);self.assertEqual(result['binding'],binding);self.assertEqual(result['events'],d._json_exact_integers(trace['events']));self.assertEqual(result['format'],'operator-trace/v1');self.assertEqual(result['diagnosticContext']['eventScope'],'diagnostic-workload-including-input-setup-with-verified-marker-sample-window')
  window=result['diagnosticContext']['tracePhase'];self.assertEqual(window['sourceFile'],result['diagnosticContext']['reportHashes'][0]['path']);self.assertEqual({event['sourceFile'] for event in result['events']},{window['sourceFile']});self.assertIsInstance(window['boundary']['start'],str)
  mocked=d.project('tracer',{**trace,'source':'tool','simulated':True},binding,base._diagnostic_result);self.assertEqual(mocked['status'],'mocked');self.assertEqual(mocked['events'],[])
 def test_release_unknown_blocks_next_tool(self):
  old=self.collector.execute
  def unreleased(*args):
   result=old(*args);return {**result,'resourceRelease':{'confirmed':False}}
  self.collector.execute=unreleased;first=self.collect('tracer');count=len(self.calls);second=self.collect('profiler');self.assertEqual(first['code'],'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');self.assertEqual(second['code'],'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');self.assertEqual(len(self.calls),count)
 def test_coarse_filesystem_timestamp_accepts_new_owned_reports(self):
  original_stat=Path.stat
  class CoarseStat:
   def __init__(self,value): self.value=value
   def __getattr__(self,name):
    if name=='st_mtime_ns': return self.value.st_mtime_ns//1000000000*1000000000
    return getattr(self.value,name)
  def coarse_stat(file,*args,**kwargs): return CoarseStat(original_stat(file,*args,**kwargs))
  with patch.object(Path,'stat',coarse_stat):
   trace=self.collect('tracer');profile=self.collect('profiler')
  self.assertEqual(trace['status'],'completed',trace);self.assertEqual(profile['status'],'completed',profile)
  self.assertEqual(trace['diagnosticContext']['freshness']['mtimeNs']%1000000000,0)
  self.assertTrue((Path(trace['artifactDir'])/'collection-start.json').is_file())
 def test_start_marker_is_exclusive_and_old_report_still_rejected(self):
  started=d.create_start_marker(self.root);old=self.root/'old.json';write(old,{'fixture':True});os.utime(old,ns=(started-2000000000,started-2000000000))
  with self.assertRaises(d.DiagnosticError): d.fresh_file(old,self.root,started)
  with self.assertRaises(FileExistsError): d.create_start_marker(self.root)
 def test_candidate_profiler_role_keeps_paired_trace_without_paired_counters(self):
  self.task['payload']['diagnosticsPlan'].update(baselineComparison=True,role='candidate',metrics=['Total Cycles'])
  (self.root/'oracle.py').write_text('# distinct oracle fixture',encoding='utf-8')
  trace=self.collect('tracer');profile=self.collect('profiler')
  self.assertEqual(trace['baseline']['status'],'completed',trace)
  self.assertEqual(profile['status'],'completed',profile);self.assertNotIn('baseline',profile)
  self.assertEqual(profile['diagnosticContext']['role'],'candidate');self.assertFalse(profile['comparisonUsable'])
  self.assertEqual(sum('--odname' in argv for argv in self.calls),1)
  self.assertEqual(sum('perf_exec' in argv for argv in self.calls),1)
  base_spec=importlib.util.spec_from_file_location('cost_projection',ROOT/'tools/local-c500-runner.py')
  base=importlib.util.module_from_spec(base_spec);base_spec.loader.exec_module(base)
  tr=d.project('tracer',trace,{},base._diagnostic_result);pr=d.project('profiler',profile,{},base._diagnostic_result)
  self.assertEqual(tr['cost'],{'collectionMs':10,'probeMs':10,'totalMs':20,'sharedWith':None})
  self.assertEqual(tr['baseline']['cost']['sharedWith'],'candidate')
  self.assertEqual(pr['cost'],{'collectionMs':10,'probeMs':20,'totalMs':30,'sharedWith':None})
 def test_paired_one_trace_one_profiler_preserves_roles_and_exact_inputs(self):
  self.task['payload']['diagnosticsPlan']['baselineComparison']=True
  (self.root/'oracle.py').write_text('# distinct oracle fixture',encoding='utf-8')
  trace=self.collect('tracer');profile=self.collect('profiler')
  self.assertEqual([trace['status'],trace['baseline']['status'],profile['status'],profile['baseline']['status']],['completed']*4)
  self.assertEqual(sum('--odname' in argv for argv in self.calls),1);self.assertEqual(sum('perf_exec' in argv for argv in self.calls),1)
  argv=profile['command'];self.assertIn('--custom',argv);self.assertNotIn('--profile-from-start',argv);self.assertEqual(argv[argv.index('--counts')+1],'0');self.assertEqual(argv[argv.index('--custom')+1],'--metrics')
  self.assertNotEqual(trace['diagnosticContext']['candidateSourceDigest'],trace['baseline']['diagnosticContext']['executedSourceDigest'])
  for record,role,kernel in [(profile,'candidate','_gemm_kernel'),(profile['baseline'],'baseline','_baseline_kernel')]:
   context=record['diagnosticContext'];self.assertEqual(context['role'],role);self.assertEqual(context['inputFingerprint'],trace['diagnosticContext']['inputFingerprint'])
   self.assertEqual(record['metrics']['kernels'][0]['kernelName'],kernel);self.assertEqual(len(record['metrics']['kernels']),1)
   self.assertEqual(context['phaseEvidence']['status'],'api_range_observed');self.assertTrue(context['phaseEvidence']['receiptHash']);self.assertTrue(context['warmStateVerified'])
  self.assertEqual(trace['diagnosticContext']['phaseEvidence']['status'],'unknown');self.assertTrue(trace['diagnosticContext']['warmStateVerified']);self.assertEqual(trace['diagnosticContext']['tracePhase']['status'],'sample_window_verified')
  spec=importlib.util.spec_from_file_location('base_pair_projection',ROOT/'tools/local-c500-runner.py');base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
  binding={'candidateDigest':'candidate','runId':'run','taskId':'task','sourceRunId':'source','semanticDigest':'semantic'}
  projected=d.project('profiler',profile,binding,base._diagnostic_result);self.assertEqual(projected['baseline']['binding'],binding);self.assertEqual(projected['baseline']['metrics'],profile['baseline']['metrics'])
  projected_trace=d.project('tracer',trace,binding,base._diagnostic_result)
  self.assertEqual(projected_trace['baseline']['binding'],binding)
  event_identity=lambda rows:[(row['name'],int(row['ts']),int(row['dur']),row['phase']) for row in rows]
  self.assertEqual(event_identity(projected_trace['events']),event_identity(trace['events']))
  self.assertEqual(event_identity(projected_trace['baseline']['events']),event_identity(trace['baseline']['events']))
 def test_missing_custom_help_cannot_authorize_api_range_command(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];self.fault='missing-custom-help';profile=self.collect('profiler')
  self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_PHASE_CONTROL_UNAVAILABLE');self.assertFalse(profile['attempted']);self.assertFalse(any('perf_exec' in argv for argv in self.calls))
 def test_actual_comma_split_report_is_retained_but_still_rejected(self):
  self.assertEqual(hashlib.sha256(REAL_SPLIT_BYTES).hexdigest(),'7058dfd06a0ba141672e53499512512962e662d1d36c22fb7240f1e61d5cc0af')
  # Replay the already retained bad producer config against exact supported
  # selectors. A new native-selector request is blocked before perf_exec below.
  self.collector.plan['kernelNames']=['_row_softmax_kernel']
  self.fault='real-selector-split';profile=self.collect('profiler')
  self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_REPORT_MISMATCH');self.assertEqual(profile['status'],'failed');self.assertNotIn('metrics',profile)
  self.assertEqual(profile['rawReportRetention']['status'],'retained');self.assertEqual((Path(profile['artifactDir'])/'reports/mcProfiler.json').read_bytes(),REAL_SPLIT_BYTES)
  self.assertFalse(profile['diagnosticContext']['warmStateVerified']);self.assertEqual(profile['diagnosticContext']['reportedPhaseCondition']['status'],'not_accepted')
  self.assertTrue(profile['diagnosticContext']['reportedPhaseCondition']['profileFromStart']);self.assertTrue(profile['diagnosticContext']['reportHashes'])
  self.assertEqual(profile['diagnosticContext']['candidateSourceDigest'],d.digest(self.root/'candidate.py'));self.assertEqual(profile['diagnosticContext']['oracleDigest'],d.digest(self.root/'oracle.py'))
  spec=importlib.util.spec_from_file_location('mismatch_projection',ROOT/'tools/local-c500-runner.py');base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
  projected=d.project('profiler',profile,{'taskId':'same-frozen-task'},base._diagnostic_result);self.assertEqual(projected['status'],'failed');self.assertEqual(projected['metrics'],{});self.assertEqual(projected['binding']['taskId'],'same-frozen-task')
 def test_complete_candidate_native_selectors_are_unsupported_without_narrowing(self):
  names=['_row_softmax_kernel','void native_softmax<float, float>(float*, int)']
  self.collector.plan['kernelNames']=names;profile=self.collect('profiler')
  self.assertEqual((profile['status'],profile['code']),('not_supported',d.SELECTOR_UNSUPPORTED))
  self.assertFalse(profile['attempted']);self.assertFalse(profile['real']);self.assertNotIn('metrics',profile)
  self.assertFalse(any('perf_exec' in argv for argv in self.calls));self.assertFalse((Path(profile['artifactDir'])/'target.json').exists())
  self.assertEqual(profile['diagnosticContext']['profiledWorkloadKernelNames'],names)
  self.assertEqual(profile['diagnosticContext']['profilerSelectors'],names+list(d.MARKER_NAMES.values()))
  self.assertFalse(profile['comparisonUsable']);self.assertFalse(profile['diagnosticContext']['warmStateVerified'])
  identity=profile['selectorFailureIdentity'];self.assertEqual(identity['unsupportedKernelNames'],names[1:])
  self.assertEqual(identity['toolVersion'],'3.8.1.4');self.assertEqual(profile['failureClassification'],'structural');self.assertFalse(profile['retryable'])
  _,same=d.selector_capability(list(reversed(names)),'3.8.1.4',self.collector.hardware)
  self.assertEqual(identity['selectorDigest'],same['selectorDigest'])
  _,different=d.selector_capability([names[0],names[1]+' const'],'3.8.1.4',self.collector.hardware)
  self.assertNotEqual(identity['selectorDigest'],different['selectorDigest'])
  count=sum('perf_exec' in argv for argv in self.calls);self.collect('profiler')
  self.assertEqual(sum('perf_exec' in argv for argv in self.calls),count)
 def test_paired_native_baseline_collects_only_full_candidate_with_marker_proof(self):
  self.collector.plan['baselineComparison']=True;self.fault='native-baseline'
  (self.root/'oracle.py').write_text('# distinct baseline',encoding='utf-8')
  trace=self.collect('tracer');profile=self.collect('profiler')
  self.assertEqual([trace['status'],trace['baseline']['status']],['completed']*2)
  self.assertEqual(profile['status'],'completed',profile);self.assertEqual(profile['collectionScope'],'candidate_only')
  self.assertFalse(profile['comparisonUsable']);self.assertFalse(profile['diagnosticContext']['comparisonUsable'])
  self.assertEqual(sum('--odname' in argv for argv in self.calls),1);self.assertEqual(sum('perf_exec' in argv for argv in self.calls),1)
  names=profile['command'][profile['command'].index('--kernelnames')+1:profile['command'].index('--counts')]
  self.assertEqual(names,['_gemm_kernel']+list(d.MARKER_NAMES.values()))
  self.assertEqual(d.load_json(Path(profile['artifactDir'])/'target.json')['role'],'candidate')
  context=profile['diagnosticContext'];self.assertTrue(context['warmStateVerified'])
  self.assertEqual(context['markerRangeVerification']['observedReportCounts'],d.MARKER_REPORT_COUNTS)
  self.assertEqual(set(context['phaseEvidence']['targetSequence'][i]['role'] for i in range(2)),{'candidate'})
  baseline=profile['baseline'];self.assertEqual((baseline['status'],baseline['code']),('not_supported',d.SELECTOR_UNSUPPORTED))
  self.assertFalse(baseline['attempted']);self.assertFalse(baseline['comparisonUsable']);self.assertNotIn('metrics',baseline)
  self.assertEqual(baseline['diagnosticContext']['executedSourceDigest'],d.digest(self.root/'oracle.py'))
  self.assertEqual(context['unsupportedBaseline']['selectorFailureIdentity'],baseline['selectorFailureIdentity'])
  self.assertEqual(baseline['selectorFailureIdentity']['unsupportedKernelNames'],self.collector.role_kernels['baseline'])
  self.assertEqual([kernel['kernelName'] for kernel in profile['metrics']['kernels']],['_gemm_kernel'])
  spec=importlib.util.spec_from_file_location('partial_projection',ROOT/'tools/local-c500-runner.py');base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
  projected=d.project('profiler',profile,{'taskId':'partial-frozen-task'},base._diagnostic_result)
  self.assertEqual(projected['collectionScope'],'candidate_only');self.assertFalse(projected['comparisonUsable'])
  self.assertEqual(projected['baseline']['status'],'not_supported');self.assertEqual(projected['baseline']['metrics'],{})
  self.assertEqual(projected['baseline']['selectorFailureIdentity'],baseline['selectorFailureIdentity'])
  self.assertEqual(projected['baseline']['binding']['taskId'],'partial-frozen-task')
  mocked=d.project('profiler',{**profile,'source':'mock','simulated':True,'comparisonUsable':True},{},base._diagnostic_result)
  self.assertEqual(mocked['status'],'mocked');self.assertFalse(mocked['comparisonUsable']);self.assertEqual(mocked['metrics'],{})
 def test_candidate_only_partial_still_rejects_bad_range_and_retains_raw_failure(self):
  self.collector.plan['baselineComparison']=True;self.fault='native-baseline';self.collect('tracer')
  self.fault='marker-before';profile=self.collect('profiler')
  self.assertEqual(profile['status'],'failed');self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_REPORT_PHASE_MISMATCH')
  self.assertNotIn('metrics',profile);self.assertFalse(profile['comparisonUsable']);self.assertFalse(profile['diagnosticContext']['warmStateVerified'])
  self.assertEqual(profile['baseline']['status'],'not_supported');self.assertEqual(profile['rawReportRetention']['status'],'retained')
  self.assertNotIn('selectorFailureIdentity',profile)
 def test_candidate_only_prerequisite_failure_cannot_manufacture_selector_identity(self):
  self.collector.plan['baselineComparison']=True;self.fault='native-baseline';self.collect('tracer')
  count=len(self.calls)
  with patch.object(self.collector,'remaining',return_value=0): profile=self.collect('profiler')
  self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT');self.assertEqual(len(self.calls),count)
  self.assertEqual(profile['baseline']['code'],profile['code']);self.assertEqual(profile['baseline']['status'],'skipped')
  self.assertNotIn('selectorFailureIdentity',profile);self.assertNotIn('selectorFailureIdentity',profile['baseline'])
  self.collector.release_unconfirmed=True;profile=self.collect('profiler')
  self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');self.assertEqual(len(self.calls),count)
  self.assertFalse(profile['resourceRelease']['confirmed']);self.assertNotIn('selectorFailureIdentity',profile['baseline'])
 def test_candidate_only_missing_custom_capability_is_not_selector_evidence(self):
  self.collector.plan['baselineComparison']=True;self.fault='native-baseline';self.collect('tracer')
  self.fault='missing-custom-help';profile=self.collect('profiler')
  self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_PHASE_CONTROL_UNAVAILABLE')
  self.assertEqual(profile['baseline']['status'],'skipped');self.assertEqual(profile['baseline']['code'],profile['code'])
  self.assertNotIn('selectorFailureIdentity',profile['baseline']);self.assertNotIn('unsupportedBaseline',profile['diagnosticContext'])
  self.assertFalse(any('perf_exec' in argv for argv in self.calls))
 def test_unknown_tool_version_only_attempts_literal_names_with_strict_reports(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];self.fault='unknown-version'
  profile=self.collect('profiler');self.assertEqual(profile['status'],'completed',profile)
  capability=profile['diagnosticContext']['selectorCapability']
  self.assertEqual(capability['toolVersion'],'9.9.9.9');self.assertEqual(capability['status'],'literal-report-validation-required')
  self.assertTrue(capability['reportIdentityVerified']);self.assertFalse(profile['comparisonUsable'])
  self.collector.plan['kernelNames']=['void native<float, float>()'];count=sum('perf_exec' in argv for argv in self.calls)
  profile=self.collect('profiler');self.assertEqual(profile['status'],'not_supported');self.assertEqual(profile['selectorFailureIdentity']['toolVersion'],'9.9.9.9')
  self.assertEqual(sum('perf_exec' in argv for argv in self.calls),count)
 def test_report_boolean_is_observation_not_range_authority(self):
  self.collector.plan['kernelNames']=['_gemm_kernel']
  for fault in ('phase-from-start','phase-missing','phase-false-string'):
   self.fault=fault;profile=self.collect('profiler')
   self.assertEqual(profile['status'],'completed',profile);self.assertTrue(profile['diagnosticContext']['warmStateVerified'])
   self.assertEqual(profile['diagnosticContext']['reportedPhaseCondition']['status'],'observed-not-range-authority')
   self.assertEqual(profile['diagnosticContext']['markerRangeVerification']['observedReportCounts'],d.MARKER_REPORT_COUNTS)
 def test_missing_extra_or_outside_markers_are_retained_and_rejected(self):
  self.collector.plan['kernelNames']=['_gemm_kernel']
  for fault in ('marker-before','marker-after','marker-missing','marker-extra'):
   self.fault=fault;profile=self.collect('profiler')
   self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_REPORT_PHASE_MISMATCH',profile);self.assertEqual(profile['status'],'failed');self.assertNotIn('metrics',profile)
   self.assertEqual(profile['rawReportRetention']['status'],'retained');self.assertFalse(profile['diagnosticContext']['warmStateVerified'])
 def test_timed_out_profiler_retains_owned_reports_without_accepting_metrics(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];self.fault='timeout-after-report';profile=self.collect('profiler')
  self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_TIMEOUT');self.assertEqual(profile['status'],'failed');self.assertNotIn('metrics',profile)
  self.assertEqual(profile['rawReportRetention']['status'],'retained');self.assertTrue(profile['diagnosticContext']['reportHashes'])
  self.assertTrue((Path(profile['artifactDir'])/'reports/mcProfiler.json').is_file())
  spec=importlib.util.spec_from_file_location('failed_projection',ROOT/'tools/local-c500-runner.py');base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
  projected=d.project('profiler',profile,{},base._diagnostic_result);self.assertEqual(projected['status'],'failed');self.assertEqual(projected['metrics'],{})
 def test_failed_report_archive_does_not_replace_failure_or_admit_wrong_owner(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];self.fault='timeout-after-report-wrong-owner';profile=self.collect('profiler')
  self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_TIMEOUT');self.assertEqual(profile['rawReportRetention']['code'],'METAX_DIAGNOSTIC_STALE_REPORT')
  self.assertNotIn('metrics',profile);self.assertFalse((Path(profile['artifactDir'])/'reports').exists())
 def test_shared_kernel_names_never_claim_baseline_attribution(self):
  self.task['payload']['diagnosticsPlan']['baselineComparison']=True;self.fault='same-kernel';self.collect('tracer');profile=self.collect('profiler')
  self.assertEqual(profile['status'],'completed');self.assertEqual(profile['baseline']['code'],'METAX_DIAGNOSTIC_KERNEL_ATTRIBUTION_AMBIGUOUS');self.assertNotIn('metrics',profile['baseline'])
  self.assertEqual(sum('perf_exec' in argv for argv in self.calls),1)
 def test_paired_budget_is_not_restarted_for_baseline(self):
  self.task['payload']['diagnosticsPlan']['baselineComparison']=True
  original=self.collector.execute
  def exhausting(argv,*args):
   result=original(argv,*args)
   if '--odname' in argv: self.collector.started-=173
   return result
  self.collector.execute=exhausting
  trace=self.collect('tracer');count=len(self.calls);profile=self.collect('profiler')
  self.assertEqual([trace['status'],trace['baseline']['status']],['completed','completed'])
  self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT');self.assertEqual(profile['baseline']['code'],'METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT');self.assertEqual(len(self.calls),count)
 def test_missing_phase_and_different_input_bytes_fail_closed(self):
  self.fault='missing-phase';self.assertEqual(self.collect('tracer')['code'],'METAX_DIAGNOSTIC_PHASE_UNWITNESSED')
  self.task['payload']['diagnosticsPlan']['baselineComparison']=True;self.fault='input-mismatch';trace=self.collect('tracer')
  self.assertEqual([trace['code'],trace['baseline']['code']],['METAX_DIAGNOSTIC_INPUT_MISMATCH']*2);self.assertEqual(self.collector.role_kernels,{})
 def test_baseline_release_unknown_propagates_and_blocks_profiler(self):
  self.task['payload']['diagnosticsPlan']['baselineComparison']=True;original=self.collector.execute
  def unreleased(argv,cwd,*args):
   result=original(argv,cwd,*args)
   if '--odname' in argv and d.load_json(Path(cwd)/'target.json')['role']=='combined': result['resourceRelease']={'confirmed':False}
   return result
  self.collector.execute=unreleased;trace=self.collect('tracer');count=len(self.calls);profile=self.collect('profiler')
  self.assertFalse(trace['resourceRelease']['confirmed']);self.assertEqual(profile['code'],'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');self.assertEqual(len(self.calls),count)
 def test_combined_trace_keeps_separate_windows_and_never_accepts_missing_role(self):
  self.collector.plan['baselineComparison']=True
  for fault in (None,'trace-role-missing','trace-baseline-marker-missing','role-source-mismatch','role-order-mismatch','role-phase-missing','input-mismatch','trace-adapter-mismatch'):
   with self.subTest(fault=fault):
    self.fault=fault;before=len(self.calls);trace=self.collect('tracer')
    self.assertEqual(sum('--odname' in argv for argv in self.calls[before:]),1)
    if fault:
     self.assertNotEqual(trace['status'],'completed');self.assertNotEqual(trace['baseline']['status'],'completed')
     self.assertEqual(self.collector.role_kernels,{})
     self.assertNotIn('events',trace);self.assertNotIn('events',trace['baseline'])
    else:
     left,right=trace['diagnosticContext'],trace['baseline']['diagnosticContext']
     self.assertEqual(left['tracePhase']['role'],'candidate');self.assertEqual(right['tracePhase']['role'],'baseline')
     self.assertLess(left['tracePhase']['boundary']['end'],right['tracePhase']['boundary']['start'])
     self.assertEqual(left['tracePhase']['reportSha256'],right['tracePhase']['reportSha256'])
     self.assertEqual(left['inputFingerprint'],right['inputFingerprint'])
     self.assertEqual({e['name'] for e in trace['events'] if e['phase']=='sample'},{'_gemm_kernel'})
     self.assertEqual({e['name'] for e in trace['baseline']['events'] if e['phase']=='sample'},{'_baseline_kernel'})
 def test_combined_target_calls_each_role_ten_times_and_checks_mutation_between_roles(self):
  port=types.ModuleType('combined_trace_cpu_port');port.calls=[];port.mutate=False
  (self.root/'candidate.py').write_text('import combined_trace_cpu_port as p\ndef run(i):\n p.calls.append("candidate")\n if p.mutate: i["value"] += 1\n',encoding='utf-8')
  (self.root/'oracle.py').write_text('import combined_trace_cpu_port as p\ndef run(i): p.calls.append("baseline")\ndef get_benchmark_inputs(): return [{"name":"primary","inputs":{"value":1}}]\n',encoding='utf-8')
  write(self.root/'task.json',self.task)
  config={'candidate':str(self.root/'candidate.py'),'oracle':str(self.root/'oracle.py'),'candidateDigest':d.digest(self.root/'candidate.py'),'oracleDigest':d.digest(self.root/'oracle.py'),'task':str(self.root/'task.json'),'profile':'primary','role':'combined','traceMarkers':True,'markerAdapterDigest':d.digest(d.__file__),'receipt':str(self.root/'target.json')}
  write(self.root/'config.json',config)
  torch=types.ModuleType('torch');torch.cuda=types.SimpleNamespace(synchronize=lambda:None)
  fingerprint=lambda inputs,_:('sha256:'+hashlib.sha256(str(inputs).encode()).hexdigest(),[{'name':'CPU fixture','shape':[],'dtype':'not-hardware'}])
  old_path=list(sys.path)
  try:
   with patch.dict(sys.modules,{'torch':torch,'combined_trace_cpu_port':port}),patch.object(d,'profiler_markers',side_effect=lambda _:cpu_markers()),patch.object(d,'input_fingerprint',side_effect=fingerprint):
    d.diagnostic_target(self.root/'config.json');receipt=d.load_json(self.root/'target.json')
    self.assertEqual(port.calls,['candidate']*10+['baseline']*10)
    self.assertEqual(receipt['traceRoleOrder'],['candidate','baseline'])
    self.assertEqual(receipt['roleInputFingerprints']['candidate'],receipt['roleInputFingerprints']['baseline'])
    self.assertEqual(receipt['roleSourceDigests'],{'candidate':config['candidateDigest'],'baseline':config['oracleDigest']})
    for role in ('candidate','baseline'):d.validate_phase_evidence(receipt['rolePhaseEvidence'][role],(role,),False)
    (self.root/'target.json').unlink();port.calls=[];port.mutate=True
    with self.assertRaises(d.DiagnosticError) as error:d.diagnostic_target(self.root/'config.json')
    self.assertEqual(error.exception.code,'METAX_DIAGNOSTIC_INPUT_MUTATED')
    self.assertEqual(port.calls,['candidate']*10);self.assertFalse((self.root/'target.json').exists())
  finally:sys.path[:]=old_path
 def test_real_cpu_workload_warms_both_roles_before_start_and_stops_after_sync(self):
  calls=[]
  def function(role): return lambda inputs:calls.append(role)
  control={'start':lambda:calls.append('start') or 0,'stop':lambda:calls.append('stop') or 0,'witness':{'libraryPath':'CPU-fixture','headerSha256':'sha256:'+'d'*64,'symbols':['mcProfilerStart','mcProfilerStop']}}
  phases=d.observe_workload([('candidate',function('C')),('baseline',function('B'))],{},lambda:calls.append('sync'),control,cpu_markers(calls))
  self.assertEqual(calls,['C']*5+['sync']+['B']*5+['sync']+['before_range','marker-sync']*2+['start']+['inside_range','marker-sync']*3+['C']*5+['sync']+['B']*5+['sync','stop']+['after_range','marker-sync']*4)
  for phase in phases.values(): d.validate_phase_evidence(phase,('candidate','baseline'),True)
  phases['candidate']['targetSequence'][0],phases['candidate']['targetSequence'][1]=phases['candidate']['targetSequence'][1],phases['candidate']['targetSequence'][0]
  with self.assertRaises(d.DiagnosticError): d.validate_phase_evidence(phases['candidate'],('candidate','baseline'),True)
 def test_candidate_exception_is_preserved_and_profiler_stops(self):
  count=0;calls=[]
  def candidate(inputs):
   nonlocal count
   count+=1
   if count==6: raise ValueError('candidate fixture failure')
  control={'start':lambda:0,'stop':lambda:calls.append('stopped') or 0,'witness':{}}
  with self.assertRaisesRegex(ValueError,'candidate fixture failure'): d.observe_workload([('candidate',candidate)],{},lambda:None,control,cpu_markers())
  self.assertEqual(calls,['stopped'])
 def test_actual_calibration_raw_pairs_replay_narrow_and_reject_wide(self):
  # Exact retained producer bytes from archive be46211348bbb2efae9ff129bca27eb692f11597c5bb3de293f732fe34dbd747.
  # This CPU replay is not a new hardware qualification or candidate measurement.
  retained={'narrow': {'1_phase_inside_range_7fb4915d4131.txt.json': ('246f22596f14ed5c5dc4831cfbfd6619e5532ccb4b9867e5b18414254178f83d', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "1,982.71(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '1_phase_inside_range_7fb4915d4131_dumped_result.json': ('546f41a4d24d14e11bef981b85f6d0563462d51ba8846686ea5809b951378521', b'{\n    "Summary": [\n        {\n            "data": 1982.706,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '2_phase_inside_range_7fb4915d4131.txt.json': ('5c2332026fe6734631f59bbe9daec975ef74f704f9cfa75eca8a5c047ce131ba', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "1,914.60(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '2_phase_inside_range_7fb4915d4131_dumped_result.json': ('4ede5b7de883968998a313b6e3716b973f384e3b69ab2948f72c6f85db0270eb', b'{\n    "Summary": [\n        {\n            "data": 1914.602,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '3_phase_inside_range_7fb4915d4131.txt.json': ('958bd368204077d9421a3a2fdc37091a87bb9f9381b086b4ac4a3d53e7d088da', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "1,904.79(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '3_phase_inside_range_7fb4915d4131_dumped_result.json': ('8866445e40dc3ec6bde5b01a5769199025236497aeb96d780c2a4c6c1a3f9661', b'{\n    "Summary": [\n        {\n            "data": 1904.79,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '4_period0.txt.json': ('7b0715a012ce4e47d7f5afd18634ac1d10051dc001609ce28516d879d38b2774', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "26,479.40(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 12.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '4_period0_dumped_result.json': ('c2d345d0b38ea620a159df06ba572a34d759897d3bdd71aab746fb9e2cce425d', b'{\n    "Summary": [\n        {\n            "data": 26479.398,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 12.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), 'mcProfiler.json': ('8d5040e4542799d58639e2c9541f20268188aaa2c0af47d930369d2f6068639c', b'{\n  "perfList": {\n    "ISU": [\n      [\n        1,\n        "AP_PERF_WAVES"\n      ],\n      [\n        43,\n        "AP_PERF_INST_CYCLES_MMA"\n      ],\n      [\n        89,\n        "AP_PERF_ISU_AP_BUSY"\n      ]\n    ],\n    "CE": [\n      [\n        2,\n        "CE_PERF_BUSY_CYCLES"\n      ]\n    ]\n  },\n  "action": "config,disable,read_dump,enable,kernel_collect",\n  "conditions": {\n    "kernelnames": [\n      "phase_before_range_7fb4915d4131",\n      "phase_inside_range_7fb4915d4131",\n      "phase_after_range_7fb4915d4131"\n    ],\n    "include": true,\n    "is_perkernel": true,\n    "is_multi_device": false,\n    "profile_from_start": true\n  }\n}')}, 'wide': {'10_period0.txt.json': ('afe8335ee8acad45a8975e05375e9736b6780fa4852d5b14ff3fed56900563ca', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "1,371,135.57(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 36.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '10_period0_dumped_result.json': ('7cda6980f344f8f145fa2d6f764e025877167c100ab133f051036a71e87707f5', b'{\n    "Summary": [\n        {\n            "data": 1371135.568,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 36.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '1_phase_before_range_7fb4915d4131.txt.json': ('da534966f7603245961807835aa14cb5fd16b694413c14920d97603ebed9d6c9', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "2,691.59(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '1_phase_before_range_7fb4915d4131_dumped_result.json': ('e6fd39b75a940ae79a141ad3c6032aa8a487c31b4c5659601803829ad37b75a4', b'{\n    "Summary": [\n        {\n            "data": 2691.591,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '2_phase_before_range_7fb4915d4131.txt.json': ('e0eb7185a43735142217ead0664e4275227f5d582dc00bebad050739da005e16', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "2,121.81(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '2_phase_before_range_7fb4915d4131_dumped_result.json': ('4b2adcb6fba8c6ada5078ec43f4cf73a9842816e6fdae2fc5a70322739a9d3d8', b'{\n    "Summary": [\n        {\n            "data": 2121.808,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '3_phase_inside_range_7fb4915d4131.txt.json': ('d7c660fea637ca2548732327959b0190e44188c43361e455cd8dd6697ef6b5f2', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "2,156.92(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '3_phase_inside_range_7fb4915d4131_dumped_result.json': ('b254e92adcde649fb5c8d1dfb2182947ddabee520d11b892147fce9237d3df3d', b'{\n    "Summary": [\n        {\n            "data": 2156.918,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '4_phase_inside_range_7fb4915d4131.txt.json': ('60898e829f331769a2e63a72715088381b3f34900f8efb517adc1f53dcac8ca2', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "2,129.16(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '4_phase_inside_range_7fb4915d4131_dumped_result.json': ('b55a436cf45caacbc305aec95e6b47157486456f66b047b504b61a79d8fb1b3a', b'{\n    "Summary": [\n        {\n            "data": 2129.164,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '5_phase_inside_range_7fb4915d4131.txt.json': ('0a96ae1c87f3683dd8bbcdb83e38090990a7ff0ba45ee3194c2aa37f975a3b71', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "2,105.30(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '5_phase_inside_range_7fb4915d4131_dumped_result.json': ('99b795a3c0556af7037071c17ffab37017fe0e30c784c3f5c6f9a56d6161ca97', b'{\n    "Summary": [\n        {\n            "data": 2105.305,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '6_phase_after_range_7fb4915d4131.txt.json': ('64a9a642e251c15ed93b8233c80224f88500e08b491d538cbce7ca37f7692dc6', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "2,160.72(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '6_phase_after_range_7fb4915d4131_dumped_result.json': ('969972a7a1167aa577589ac39d86874158f97fb77f0077911f29b126622151ac', b'{\n    "Summary": [\n        {\n            "data": 2160.718,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '7_phase_after_range_7fb4915d4131.txt.json': ('ca88b2beae08d5aa8bcb281f8a38fb17cdfcdf73843bb10afd254d120c7036d1', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "2,112.51(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '7_phase_after_range_7fb4915d4131_dumped_result.json': ('3dfbfd2ecc98e04a39b7932d807298cb87e5a47a27c99983747e73fd2ca07f61', b'{\n    "Summary": [\n        {\n            "data": 2112.506,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '8_phase_after_range_7fb4915d4131.txt.json': ('7cdb7e73ab4254d9a9a4c6bb4b0d201f0d6a0cb0c4756540f5bcbf9131e5dc39', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "2,129.89(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '8_phase_after_range_7fb4915d4131_dumped_result.json': ('a1977b3b2eb93d3a3cb4b78116db045acbfe177d2fb491342ba5bef9510ec30a', b'{\n    "Summary": [\n        {\n            "data": 2129.89,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), '9_phase_after_range_7fb4915d4131.txt.json': ('d8d169940b03ca2943fe0ed5190aeab5f7eda47ce351b372c4c5d2b193da5dfe', b'{\n    "Summary": [\n        {\n            "name": "Total Cycles",\n            "description": "cycles use by kernel",\n            "value": "2,074.20(Kcycles)"\n        }\n    ],\n    "Occupancy": [\n        {\n            "name": "Achieved waves",\n            "description": "number of achieved waves",\n            "value": 4.0\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "name": "AP MMA Duty ratio",\n            "description": "MMA Duty ratio relative to AP active",\n            "value": "0.0%"\n        }\n    ]\n}'), '9_phase_after_range_7fb4915d4131_dumped_result.json': ('568677ed48a8522f5fdd78a1325ab9e762d76bbeceba2d5d195721abc9264cd4', b'{\n    "Summary": [\n        {\n            "data": 2074.196,\n            "isError": false,\n            "message": "",\n            "name": "Total Cycles"\n        }\n    ],\n    "Occupancy": [\n        {\n            "data": 4.0,\n            "isError": false,\n            "message": "",\n            "name": "Achieved waves"\n        }\n    ],\n    "GPU Throughput Statistics": [\n        {\n            "data": 0.0,\n            "isError": false,\n            "message": "",\n            "name": "AP MMA Duty ratio"\n        }\n    ]\n}'), 'mcProfiler.json': ('c85e7029efc882775a5eca5f1847b9f3fad3c0662ced92089b1d08d1666e068b', b'{\n  "perfList": {\n    "ISU": [\n      [\n        43,\n        "AP_PERF_INST_CYCLES_MMA"\n      ],\n      [\n        1,\n        "AP_PERF_WAVES"\n      ],\n      [\n        89,\n        "AP_PERF_ISU_AP_BUSY"\n      ]\n    ],\n    "CE": [\n      [\n        2,\n        "CE_PERF_BUSY_CYCLES"\n      ]\n    ]\n  },\n  "action": "config,disable,read_dump,enable,kernel_collect",\n  "conditions": {\n    "kernelnames": [\n      "phase_before_range_7fb4915d4131",\n      "phase_inside_range_7fb4915d4131",\n      "phase_after_range_7fb4915d4131"\n    ],\n    "include": true,\n    "is_perkernel": true,\n    "is_multi_device": false,\n    "profile_from_start": true\n  }\n}')}}
  for role,members in retained.items():
   directory=self.root/role;directory.mkdir()
   for name,(sha,data) in members.items():
    self.assertEqual(hashlib.sha256(data).hexdigest(),sha);(directory/name).write_bytes(data)
   config=d.load_json(directory/'mcProfiler.json')['conditions']
   self.assertIs(config['profile_from_start'],True);self.assertEqual(set(config['kernelnames']),set(d.MARKER_NAMES.values()))
   if role=='narrow':
    proof=d.verify_marker_reports(directory,list(d.MARKER_NAMES.values()),d.METRICS)
    self.assertEqual(proof['observedReportCounts'],d.MARKER_REPORT_COUNTS);self.assertEqual(len(proof['launchReports']),3)
    self.assertEqual([row['index'] for row in proof['launchReports']],[1,2,3])
   else:
    with self.assertRaises(d.DiagnosticError) as failure: d.verify_marker_reports(directory,list(d.MARKER_NAMES.values()),d.METRICS)
    self.assertEqual(failure.exception.code,'METAX_DIAGNOSTIC_REPORT_PHASE_MISMATCH')
 def test_marker_missing_pair_index_alias_collision_and_metric_error_fail(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];profile=self.collect('profiler')
  original=Path(profile['artifactDir'])/'reports'
  for fault in ('missing-pair','index-alias','index-name-collision','metric-error'):
   directory=self.root/fault;shutil.copytree(original,directory)
   raw=next(directory.glob('*'+d.MARKER_NAMES['inside_range']+'_dumped_result.json'))
   display=raw.with_name(raw.name.replace('_dumped_result.json','.txt.json'))
   if fault=='missing-pair': display.unlink()
   elif fault=='index-alias': shutil.copyfile(raw,raw.with_name('0'+raw.name))
   elif fault=='index-name-collision': shutil.copyfile(raw,raw.with_name(raw.name.split('_',1)[0]+'_'+d.MARKER_NAMES['after_range']+'_dumped_result.json'))
   else:
    value=d.load_json(raw);value['Summary'][0]['isError']=True;write(raw,value)
   with self.assertRaises(d.DiagnosticError): d.verify_marker_reports(directory,list(d.MARKER_NAMES.values())+['_gemm_kernel'],d.METRICS)
 def test_marker_scope_keeps_eight_workload_selectors_and_metrics_separate(self):
  names=['workload_'+str(i) for i in range(8)];self.collector.plan['kernelNames']=names
  result=self.collect('profiler');self.assertEqual(result['status'],'completed',result)
  selected=result['command'][result['command'].index('--kernelnames')+1:result['command'].index('--counts')]
  self.assertEqual(selected,names+list(d.MARKER_NAMES.values()));self.assertEqual(len(selected),11)
  self.assertEqual({row['kernelName'] for row in result['metrics']['kernels']},set(names))
  self.assertEqual(result['diagnosticContext']['kernelSelection']['names'],names)
  for invalid in (names+['ninth'],[d.MARKER_NAMES['inside_range']],['_gemm_kernel','_gemm_kernel']):
   self.collector.plan['kernelNames']=invalid;count=sum('perf_exec' in argv for argv in self.calls)
   result=self.collect('profiler');self.assertEqual(result['code'],'METAX_DIAGNOSTIC_KERNEL_UNKNOWN')
   self.assertEqual(sum('perf_exec' in argv for argv in self.calls),count)
 def test_marker_target_witness_missing_or_wrong_source_is_rejected(self):
  self.collector.plan['kernelNames']=['_gemm_kernel'];original=self.collector.execute
  def corrupt(argv,cwd,*args):
   result=original(argv,cwd,*args)
   if 'perf_exec' in argv:
    path=Path(cwd)/'target-receipt.json';receipt=d.load_json(path)
    receipt['rolePhaseEvidence']['candidate']['markerWitness']['adapterSourceDigest']='sha256:'+'0'*64;write(path,receipt)
   return result
  self.collector.execute=corrupt;result=self.collect('profiler')
  self.assertEqual(result['code'],'METAX_DIAGNOSTIC_PHASE_UNWITNESSED');self.assertNotIn('metrics',result)
  with self.assertRaises(d.DiagnosticError): d.observe_workload([('candidate',lambda inputs:None)],{},lambda:None,{'start':lambda:0})
 def test_import_has_no_triton_or_gpu_side_effect_and_marker_launches_are_exact(self):
  with patch.dict(sys.modules,{'torch':None,'triton':None,'triton.language':None}):
   spec=importlib.util.spec_from_file_location('diagnostic_no_gpu_import',d.__file__);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
  calls=[];scratch=object();triton=types.ModuleType('triton');language=types.ModuleType('triton.language')
  class Kernel:
   def __init__(self,function):self.function=function
   def __getitem__(self,grid):
    self_test.assertEqual(grid,(1,))
    def run(buffer,num_warps):
     self_test.assertIs(buffer,scratch);self_test.assertEqual(num_warps,4);calls.append(self.function.__name__)
     return types.SimpleNamespace(name=self.function.__name__)
    return run
  self_test=self;triton.jit=lambda function:Kernel(function);triton.language=language
  def empty(*args,**kwargs):
   self.assertEqual(args,(128,));self.assertEqual(kwargs,{'device':'cuda','dtype':'FP32'});return scratch
  torch=types.SimpleNamespace(empty=empty,float32='FP32',cuda=types.SimpleNamespace(synchronize=lambda:calls.append('sync')))
  with patch.dict(sys.modules,{'triton':triton,'triton.language':language}):
   markers=module.profiler_markers(torch)
   self.assertEqual(calls,[])
   for phase in module.MARKER_NAMES:markers['launch'](phase)
  self.assertEqual(calls,[module.MARKER_NAMES['before_range'],'sync']*2+[module.MARKER_NAMES['inside_range'],'sync']*3+[module.MARKER_NAMES['after_range'],'sync']*4)
  self.assertEqual(markers['witness']['launchCounts'],module.MARKER_LAUNCH_COUNTS)
  # An observed compiled name that differs cannot silently qualify a selector.
  class WrongKernel:
   def __getitem__(self,grid):return lambda *args,**kwargs:types.SimpleNamespace(name='foreign_kernel')
  triton.jit=lambda function:WrongKernel()
  with patch.dict(sys.modules,{'triton':triton,'triton.language':language}):
   wrong=module.profiler_markers(torch)
   with self.assertRaises(module.DiagnosticError) as failure:wrong['launch']('before_range')
   self.assertEqual(failure.exception.code,'METAX_DIAGNOSTIC_MARKER_NAME_MISMATCH')
   self.assertEqual(wrong['witness']['launchCounts']['before_range'],0)
 def test_fixed_marker_report_allowance_accepts_seventy_rejects_seventy_one(self):
  self.assertEqual(d.MAX_REPORT_JSON_FILES,64+2*d.MARKER_REPORT_COUNTS['inside_range'])
  for count in (70,71):
   attempt=self.root/('attempt-'+str(count));attempt.mkdir();started=d.create_start_marker(attempt)
   source=self.root/('global-'+str(count));source.mkdir();case='owned_case_'+str(count)
   write(source/(case+'.json'),{});write(source/'mcProfiler.json',{})
   for index in range(count-2):write(source/(str(index)+'.json'),{})
   output='output path is: '+str(source)
   if count==70:
    _,_,files=d.retain_owned_profiler_reports(output,case,attempt,started);self.assertEqual(len(files),70)
   else:
    with self.assertRaises(d.DiagnosticError) as failure:d.retain_owned_profiler_reports(output,case,attempt,started)
    self.assertEqual(failure.exception.code,'METAX_DIAGNOSTIC_REPORT_TOO_LARGE')
 def test_runtime_abi_requires_header_and_actual_library_symbols(self):
  runtime=self.root/'runtime';(runtime/'include/mcr').mkdir(parents=True);(runtime/'lib').mkdir()
  header=runtime/'include/mcr/mc_runtime_api.h';header.write_text('mcError_t mcProfilerStart(void); mcError_t mcProfilerStop(void);',encoding='utf-8');(runtime/'include/mcr/mc_runtime_types.h').write_text('typedef enum _mcError_t { mcSuccess = 0, mcErrorUnknown = 1 } mcError_t;',encoding='utf-8');(runtime/'lib/libmcruntime.so').write_bytes(b'CPU fixture')
  class Function:
   def __call__(self): return 0
  class Library: mcProfilerStart=Function();mcProfilerStop=Function()
  with patch.object(d.ctypes,'CDLL',return_value=Library()) as loader:
   control=d.profiler_control(runtime);self.assertEqual(control['start'](),0);self.assertEqual(control['start'].argtypes,[]);self.assertEqual(control['start'].restype,d.ctypes.c_int);self.assertEqual(control['witness']['headerSha256'],d.digest(header))
  header.write_text('int mcProfilerStart(int guessed);',encoding='utf-8')
  with patch.object(d.ctypes,'CDLL') as loader:
   with self.assertRaises(d.DiagnosticError) as error: d.profiler_control(runtime)
   self.assertEqual(error.exception.code,'METAX_DIAGNOSTIC_PHASE_CONTROL_UNAVAILABLE');loader.assert_not_called()

class TraceWindows(unittest.TestCase):
 """Synthetic boundary controls around retained resource rows; not live evidence."""
 def setUp(self):
  self.temporary=tempfile.TemporaryDirectory();self.addCleanup(self.temporary.cleanup);self.root=Path(self.temporary.name)
  self.report=self.root/'trace.json';self.receipt=self.root/'target-receipt.json'
  phases=d.observe_workload([('candidate',lambda inputs:None)],{},lambda:None,markers=cpu_markers())
  write(self.receipt,{'rolePhaseEvidence':phases});self.phase=phases['candidate'];self.phase['receiptHash']=d.digest(self.receipt)
  self.events=[];self.origin=1791796832457882112
  # More than ten tuning-only dispatches reproduce the old frequency mistake.
  for _ in range(20):self.add('void tuning_fill<float, int>(float*)')
  for phase in ('before_range','inside_range'):
   for _ in range(d.MARKER_LAUNCH_COUNTS[phase]):self.add(d.MARKER_NAMES[phase])
  for _ in range(5):self.add('_sample_kernel')
  self.add('_real_sample_helper')
  for _ in range(4):self.add(d.MARKER_NAMES['after_range'])
  self.save()
 def add(self,name):
  event=d.copy.deepcopy(d.parse_trace(FIXTURES/'trace.json')[0]);event.update(name=name,ts=self.origin+len(self.events)*1000000,sourceFile='trace.json');event['args']['name']=name
  self.events.append(event)
 def save(self):write(self.report,{'traceEvents':self.events})
 def verify(self):return d.verify_trace_window(self.events,self.report,self.phase,self.receipt,d.digest(d.__file__),('candidate',))
 def test_window_keeps_all_sample_names_and_excludes_tuning(self):
  evidence,names=self.verify()
  self.assertEqual(names,['_sample_kernel','_real_sample_helper'])
  self.assertEqual(evidence['status'],'sample_window_verified');self.assertEqual(evidence['observedCounts'],d.MARKER_LAUNCH_COUNTS)
  self.assertEqual(evidence['sampleDispatchCount'],6);self.assertEqual(evidence['excludedDispatchCount'],29)
  self.assertEqual(evidence['reportSha256'],d.digest(self.report));self.assertEqual(evidence['receiptHash'],d.digest(self.receipt))
  self.assertEqual(evidence['timeUnit'],'unknown');self.assertEqual(evidence['orderingWitness']['comparison'],'integer-ts-start-order-only')
  self.assertEqual([e['phase'] for e in self.events].count('sample'),6)
 def test_missing_extra_reordered_ambiguous_domain_and_source_fail_closed(self):
  mutations={
   'missing':lambda: self.events.pop(20),
   'extra':lambda: self.events.append(d.copy.deepcopy(self.events[20])),
   'reordered':lambda: self.events[20].update(ts=self.events[-1]['ts']+1),
   'foreign-device':lambda: self.events[25]['args'].update(device_id=1),
   'foreign-clock':lambda: self.events[25].update(pid=99),
   'boundary-start':lambda: self.events[25].update(ts=self.events[24]['ts']),
   'missing-domain':lambda: self.events[25]['args'].pop('device_id'),
   'foreign-report':lambda: self.events[25].update(sourceFile='old.json'),
   'unsafe-float':lambda: self.events[25].update(ts=float(self.events[25]['ts'])),
   'compiled-name':lambda: self.phase['markerWitness']['compiledNames']['inside_range'].__setitem__(0,'other'),
   'source':lambda: self.phase['markerWitness'].update(adapterSourceDigest='sha256:'+'f'*64),
   'receipt':lambda: self.phase.update(receiptHash='sha256:'+'f'*64),
   'host-order':lambda: self.phase['targetSequence'].reverse(),
  }
  original_events=d.copy.deepcopy(self.events);original_phase=d.copy.deepcopy(self.phase)
  for name,change in mutations.items():
   with self.subTest(name=name):
    self.events=d.copy.deepcopy(original_events);self.phase=d.copy.deepcopy(original_phase);change();self.save()
    with self.assertRaises(d.DiagnosticError):self.verify()
 def test_unknown_duration_never_becomes_overlap_or_time_computation(self):
  self.events[25]['dur']=10**30;self.save()
  evidence,_=self.verify()
  self.assertEqual(evidence['status'],'sample_window_verified')
  self.assertIn('not-exclusive',evidence['scope']);self.assertIn('no-duration',evidence['orderingWitness']['limitation'])
 def test_empty_or_more_than_eight_sample_names_fail_without_truncating(self):
  original=d.copy.deepcopy(self.events)
  for names in ([],['sample_'+str(i) for i in range(9)]):
   with self.subTest(names=names):
    self.events=d.copy.deepcopy(original[:25])
    for name in names:self.add(name)
    for _ in range(4):self.add(d.MARKER_NAMES['after_range'])
    self.save()
    with self.assertRaises(d.DiagnosticError) as failure:self.verify()
    self.assertEqual(failure.exception.code,'METAX_DIAGNOSTIC_KERNEL_UNKNOWN')
 def test_actual_sample_comma_helper_remains_exact_and_unsupported(self):
  self.events[30]['name']='void sample_fill<float, int>(float*)';self.events[30]['args']['name']=self.events[30]['name'];self.save()
  _,names=self.verify();capability,_=d.selector_capability(names,'3.8.1.4',{})
  self.assertEqual(capability['unsupportedKernelNames'],['void sample_fill<float, int>(float*)'])
 def test_projection_preserves_large_integer_bytes_through_node_without_mutating_raw(self):
  collection={'status':'completed','source':'tool','simulated':False,'real':True,'events':d.parse_trace(FIXTURES/'trace.json'),
   'diagnosticContext':{'edges':[2**53-1,2**53,-2**53,True,1.5]},'baseline':{'status':'failed','diagnosticContext':{'ts':-2**63}}}
  original=d.copy.deepcopy(collection)
  result=d.project('tracer',collection,{},lambda kind,item,binding:{'status':item['status'],'source':item.get('source'),'simulated':item.get('simulated'),'artifacts':{}})
  self.assertEqual(result['events'][0]['ts'],str(original['events'][0]['ts']))
  self.assertEqual(result['diagnosticContext']['edges'],[2**53-1,str(2**53),str(-2**53),True,1.5])
  self.assertEqual(result['baseline']['diagnosticContext']['ts'],str(-2**63));self.assertEqual(collection,original)
  node=shutil.which('node')
  if node:
   output=d.subprocess.run([node,'-e',"let s='';process.stdin.on('data',x=>s+=x);process.stdin.on('end',()=>process.stdout.write(JSON.stringify(JSON.parse(s))))"],input=json.dumps(result),text=True,capture_output=True,check=True)
   self.assertEqual(json.loads(output.stdout),result)


class DiagnosticCosts(unittest.TestCase):
 def project(self, collection):
  return d.project('tracer',collection,{},lambda kind,item,binding:{'status':item.get('status'),'source':item.get('source'),'artifacts':{}})
 def test_missing_cost_is_unknown_and_shared_role_is_not_double_charged(self):
  self.assertEqual(self.project({})['cost'],{'collectionMs':None,'probeMs':None,'totalMs':None,'sharedWith':None})
  collection={'artifactDir':'owned/combined','durationMs':34000,'versionProbe':{'durationMs':60}}
  collection['baseline']=dict(collection)
  result=self.project(collection)
  self.assertEqual(result['cost'],{'collectionMs':34000,'probeMs':60,'totalMs':34060,'sharedWith':None})
  self.assertEqual(result['baseline']['cost'],{'collectionMs':None,'probeMs':None,'totalMs':None,'sharedWith':'candidate'})
  self.assertNotIn('cost',collection)
  separate={'artifactDir':'owned/candidate','durationMs':34000,'versionProbe':{'durationMs':60},
    'baseline':{'artifactDir':'owned/baseline','durationMs':35000,'versionProbe':{'durationMs':70}}}
  self.assertEqual(self.project(separate)['baseline']['cost']['totalMs'],35070)
 def test_probe_failure_retains_cost_and_real_zero_is_not_unknown(self):
  observed=self.project({'attempted':False,'status':'failed','versionProbe':{'durationMs':71}})
  self.assertEqual(observed['cost'],{'collectionMs':None,'probeMs':71,'totalMs':None,'sharedWith':None})
  zero=self.project({'durationMs':0,'versionProbe':{'durationMs':0}})
  self.assertEqual(zero['cost'],{'collectionMs':0,'probeMs':0,'totalMs':0,'sharedWith':None})
 def test_partial_or_invalid_duration_never_becomes_zero(self):
  for bad in [None,-1,True,float('nan'),'12']:
   result=self.project({'durationMs':10,'versionProbe':{'durationMs':bad},'capabilityProbe':{'durationMs':3}})
   self.assertEqual(result['cost'],{'collectionMs':10,'probeMs':None,'totalMs':None,'sharedWith':None})

if __name__=='__main__': unittest.main()
