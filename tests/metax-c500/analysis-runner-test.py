"""CPU-only analysis routing and evidence tests; no hardware or model execution."""
import datetime
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('analysis_fixtures', Path(__file__).with_name('runner-test.py'))
f = importlib.util.module_from_spec(spec)
spec.loader.exec_module(f)
runner, base = f.runner, f.base

class AnalysisTests(unittest.TestCase):
    setUp = f.RunnerTests.setUp
    task_fixture = f.RunnerTests.task_fixture
    def fixture(self, directory):
        root, env, args = self.task_fixture(directory, "raise RuntimeError('analysis coordinator must not import candidate')\n")
        task = json.loads((root/'task.json').read_text('utf-8'))
        task['deadlineAt'] = (datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(minutes=5)).isoformat()
        task['payload'].update(purpose='analysis', analysisOnly=True, checks=['diagnostics'],
            analysisSource={'queueTaskId':'ended-queue-fixture','backendTaskId':'ended-backend-fixture','candidateSourceDigest':runner._sha(root/'run.py')},
            diagnosticsPlan={'schemaVersion':'operator-studio.diagnostic-plan/v1','policy':'on-demand','profile':'large','reason':'CPU fixture','tools':['tracer'],'budgetMs':180000},
            tracer={'enabled':True},profiler={'enabled':True})
        return root, env, args, task
    def run_fixture(self, root, env, args, task, condition='success'):
        (root/'task.json').write_text(json.dumps(task),encoding='utf-8')
        calls=[]
        original={'code':'METAX_C500_VERSION_MISMATCH','message':'fixture observed driver drift','phase':'preflight','role':'backend','details':{'key':'driver'}}
        def execute(argv,cwd,stdout,stderr,timeout):
            self.assertEqual(argv[argv.index('--stage')+1], 'probe')
            self.assertFalse((root/'measurement-phase').exists())
            self.assertGreater(timeout,0)
            if task['payload'].get('deadline'): self.assertLessEqual(timeout,35)
            calls.append('probe')
            record={'status':'failed','error':original} if condition=='typed-probe' else {'status':'ready','observed':{'vendor':'metax','deviceName':'MetaX C500','versions':f.POLICY,'testDouble':True}}
            Path(stdout).write_text('[]' if condition=='malformed-probe' else json.dumps(record),encoding='utf-8')
            return {'exitCode':1 if condition in ('typed-probe','nonzero-probe') else 0,'timedOut':condition=='timeout-probe','resourceRelease':{'confirmed':condition!='unreleased-probe'}}
        class Collector:
            def __init__(self,*a): pass
            def collect(self,kind):
                calls.append(kind)
                bad = kind=='tracer' and condition in ('tool-failed','tool-unreleased','mocked')
                return {'status':('mocked' if condition=='mocked' else 'failed') if bad else 'completed','source':'tool','real':condition!='mocked','simulated':condition=='mocked',
                    'code':('METAX_DIAGNOSTIC_SIMULATED' if condition=='mocked' else 'METAX_DIAGNOSTIC_TOOL_FAILED') if bad else 'METAX_DIAGNOSTIC_COLLECTED','error':'fixture tool error bytes',
                    'events':[],'metrics':{},'resourceRelease':{'confirmed':condition!='tool-unreleased'}}
        with patch.dict(os.environ,env), patch.dict(sys.modules,{'torch':None}), patch.object(base,'_run',side_effect=AssertionError('graded engine forbidden')), patch.object(runner,'run_task',side_effect=AssertionError('measurement forbidden')):
            status=runner.run_coordinated(args,execute=execute,collector_type=Collector)
        result=json.loads((root/'result.json').read_text('utf-8'))
        self.assertTrue(result['analysisOnly'])
        self.assertEqual(result['analysisSource'],task['payload']['analysisSource'])
        self.assertEqual(result['benchmark'],[])
        self.assertEqual(result['correctness']['status'],'not_run')
        self.assertEqual(result['correctness']['executedCases'],0)
        self.assertFalse(result['publishable'])
        return status,result,calls,original
    def test_requested_tools_only_and_no_graded_execution(self):
        for tools in (['tracer'],['profiler'],['tracer','profiler']):
            with self.subTest(tools=tools),tempfile.TemporaryDirectory(dir=f.ROOT/'tools/metax-c500') as directory:
                root,env,args,task=self.fixture(directory)
                task['payload']['diagnosticsPlan']['tools']=tools
                task['payload']['deadline']=(datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(seconds=40)).isoformat()
                status,result,calls,_=self.run_fixture(root,env,args,task)
                self.assertEqual(status,0,result)
                self.assertEqual(calls,['probe',*tools])
                self.assertEqual(result['measurementBinding']['candidateSourceDigest'],runner._sha(root/'run.py'))
                self.assertEqual(result['measurementBindingScope'],'source-identity-only-not-measurement')
                self.assertNotIn('benchmarkEntrypoints',result['measurementBinding'])
                self.assertEqual(result['correctness']['coverage']['skippedReason'],'analysis_only')
                self.assertFalse(result['environment']['liveHardware'])
                for field in ('experienceEvidence','measurementAudit','measurementProcess'): self.assertNotIn(field,result)
    def test_invalid_contract_and_expiry_rejected_before_process(self):
        for issue in ('id','digest','bytes','oracle','target','tools','disabled','expired','checks','analysisOnly','candidate-missing','oracle-missing','oracle-env-missing'):
            with self.subTest(issue=issue),tempfile.TemporaryDirectory(dir=f.ROOT/'tools/metax-c500') as directory:
                root,env,args,task=self.fixture(directory)
                if issue=='id': task['payload']['analysisSource']['backendTaskId']=''
                if issue=='digest': task['payload']['analysisSource']['candidateSourceDigest']='sha256:'+'0'*64
                if issue=='bytes': task['payload']['runPy']+=' # drift'
                if issue=='oracle': env['OPERATOR_LOCAL_C500_ORACLE_RUN_PY']=str(root/'run.py')
                if issue=='candidate-missing': (root/'run.py').unlink()
                if issue=='oracle-missing': (root/'oracle.py').unlink()
                if issue=='oracle-env-missing': env['OPERATOR_LOCAL_C500_ORACLE_RUN_PY']=''
                if issue=='target': task['matrix']['environments']=['C550']
                if issue=='tools': task['payload']['diagnosticsPlan']['tools']=['tracer','tracer']
                if issue=='disabled': task['payload']['tracer']['enabled']=False
                if issue=='expired': task['payload']['deadline']=(datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(seconds=1)).isoformat()
                if issue=='checks': task['payload']['checks']=['correctness','benchmark']
                if issue=='analysisOnly': task['payload']['analysisOnly']=False
                status,result,calls,_=self.run_fixture(root,env,args,task)
                self.assertEqual(status,1,result)
                self.assertEqual(calls,[])
                self.assertEqual(result['correctness']['coverage']['skippedReason'],'analysis_only')
                self.assertIsNone(result['environment']['targetProbe'])
                self.assertFalse(result['environment']['liveHardware'])
                self.assertEqual(result['executionPackage']['packageDigest'],task['payload']['packageDigest'])
                if issue=='expired': self.assertEqual(result['error']['code'],'METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT')
                if issue in ('candidate-missing','oracle-missing','oracle-env-missing'):
                    self.assertEqual(result['error']['code'],'METAX_C500_ORACLE_REQUIRED' if issue=='oracle-env-missing' else 'METAX_C500_PACKAGE_PATH_INVALID')
                    for field in ('measurementBinding','measurementBindingScope','oracleDigest','analysisPreflightProcess'):
                        self.assertNotIn(field,result)
    def test_typed_failures_and_unreleased_subtrees(self):
        for condition in ('typed-probe','unreleased-probe','nonzero-probe','malformed-probe','timeout-probe','tool-failed','tool-unreleased','mocked'):
            with self.subTest(condition=condition),tempfile.TemporaryDirectory(dir=f.ROOT/'tools/metax-c500') as directory:
                root,env,args,task=self.fixture(directory)
                task['payload']['diagnosticsPlan']['tools']=['tracer','profiler']
                status,result,calls,original=self.run_fixture(root,env,args,task,condition)
                self.assertEqual(status,1,result)
                if condition=='typed-probe': self.assertEqual(result['error'],original)
                if condition.endswith('-probe'): self.assertEqual(calls,['probe'])
                elif condition=='tool-unreleased':
                    self.assertEqual(calls,['probe','tracer'])
                    self.assertEqual(result['error']['code'],'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED')
                    self.assertEqual(result['error']['details']['originalFailure'],'fixture tool error bytes')
                    self.assertFalse(result['tracer']['artifacts']['resourceRelease']['confirmed'])
                else:
                    self.assertEqual(calls,['probe','tracer','profiler'])
                    self.assertEqual(result['error']['message'],'fixture tool error bytes')
                    self.assertEqual(result['error']['code'],'METAX_DIAGNOSTIC_SIMULATED' if condition=='mocked' else 'METAX_DIAGNOSTIC_TOOL_FAILED')

    def test_existing_collector_mock_cannot_become_success(self):
        with tempfile.TemporaryDirectory(dir=f.ROOT/'tools/metax-c500') as directory:
            root,env,args,task=self.fixture(directory)
            (root/'task.json').write_text(json.dumps(task),encoding='utf-8')
            calls=[]
            def execute(argv,cwd,stdout,stderr,timeout):
                calls.append(argv[argv.index('--stage')+1])
                Path(stdout).write_text(json.dumps({'status':'ready','observed':{'vendor':'metax','deviceName':'MetaX C500','versions':f.POLICY,'testDouble':True}}),encoding='utf-8')
                return {'exitCode':0,'timedOut':False,'resourceRelease':{'confirmed':True}}
            with patch.dict(os.environ,env),patch.dict(sys.modules,{'torch':None}),patch.object(base,'_run',side_effect=AssertionError('graded execution forbidden')):
                status=runner.run_coordinated(args,execute=execute)
            result=json.loads((root/'result.json').read_text('utf-8'))
            self.assertEqual(status,1,result)
            self.assertEqual(calls,['probe'])
            self.assertEqual(result['error']['code'],'METAX_DIAGNOSTIC_SIMULATED')
            self.assertEqual(result['tracer']['status'],'mocked')
            self.assertNotIn('profiler',result)
            self.assertEqual(result['benchmark'],[])
            self.assertEqual(result['correctness']['executedCases'],0)
    def test_probe_stdout_is_one_terminal_record(self):
        import io
        from contextlib import redirect_stdout,redirect_stderr
        observed={'vendor':'metax','deviceName':'CPU-labelled probe double'}
        def noisy_probe(**kwargs):
            print('{"looks":"like library JSON"}')
            return observed
        stdout,stderr=io.StringIO(),io.StringIO()
        with patch.object(sys,'argv',['runner.py','--stage','probe','--versions-json',json.dumps(f.POLICY)]),patch.object(runner,'probe_runtime',side_effect=noisy_probe),redirect_stdout(stdout),redirect_stderr(stderr):
            status=runner.main()
        self.assertEqual(status,0)
        self.assertEqual(json.loads(stdout.getvalue()),{'status':'ready','observed':observed})
        self.assertIn('like library JSON',stderr.getvalue())

    def test_released_reference_routes_probe_then_observer_without_formal_or_tool(self):
        for issue in ('success','simulated-probe','unreleased-probe','unknown','timeout','unreleased-observer','source-drift','environment-drift','raw-smi-only'):
            with self.subTest(issue=issue),tempfile.TemporaryDirectory(dir=f.ROOT/'tools/metax-c500') as directory:
                root,env,args,task=self.fixture(directory)
                audit=runner._reproducibility_module()
                source=(root/'oracle.py').read_text('utf-8');(root/'run.py').write_bytes(source.encode('utf-8'))
                task['purpose']='analysis'
                task['candidate']['digest']=runner._sha(root/'oracle.py')
                task['payload'].update(mode=audit.REFERENCE_MODE,runPy=source,
                    diagnosticExecutionBinding={'sourceEnvironmentDigest':'sha256:'+'a'*64,'diagnosticEnvironmentDigest':'sha256:'+'b'*64,
                        'observed':{'vendor':'metax','deviceName':'MetaX C500','versions':f.POLICY,'testDouble':False,'rawMxSmi':'old probe text'}},
                    analysisSource={'queueTaskId':'old-queue','backendTaskId':'old-native','candidateSourceDigest':runner._sha(root/'run.py'),
                                    'sourcePurpose':'baseline','sourceResultDigest':'sha256:'+'e'*64})
                task['payload']['diagnosticsPlan'].update(tools=[],baselineComparison=False,
                    reproducibility={'enabled':True,'mode':audit.REFERENCE_MODE,'order':'ABBA','budgetMs':45000})
                if issue=='source-drift':task['payload']['analysisSource']['sourceResultDigest']='invalid'
                (root/'task.json').write_text(json.dumps(task),encoding='utf-8');calls=[]
                def execute(argv,cwd,stdout,stderr,timeout):
                    self.assertEqual(argv[argv.index('--stage')+1],'probe');calls.append('probe')
                    observed={'vendor':'metax','deviceName':'MetaX C500','versions':f.POLICY,'testDouble':issue=='simulated-probe'}
                    if issue=='environment-drift':observed['unexpectedObservation']='drift'
                    if issue=='raw-smi-only':observed['rawMxSmi']='fresh probe text'
                    Path(stdout).write_text(json.dumps({'status':'ready','observed':observed}),encoding='utf-8')
                    return {'exitCode':0,'timedOut':False,'resourceRelease':{'confirmed':issue!='unreleased-probe'}}
                def collect(*args,**kwargs):
                    calls.append('observer')
                    code={'unknown':'METAX_MEASUREMENT_AUDIT_ACTIVITY_UNAVAILABLE','timeout':'METAX_MEASUREMENT_AUDIT_TIMEOUT','unreleased-observer':'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED'}.get(issue)
                    return {'status':'completed' if code is None else 'unknown' if issue=='unknown' else 'failed',
                            'advisoryOnly':True,'publishable':False,'usableForOptimization':False,
                            'analysisSource':task['payload']['analysisSource'],'error':{'code':code,'message':'fixture retained failure'} if code else None}
                class Collector:
                    def __init__(self,*args):pass
                    def collect(self,*args):self.fail('tool must not start')
                with patch.dict(os.environ,env),patch.dict(sys.modules,{'torch':None}),patch.object(audit,'collect',side_effect=collect),patch.object(runner,'_reproducibility_module',return_value=audit),patch.object(base,'_run',side_effect=AssertionError('formal engine forbidden')):
                    code=runner.run_coordinated(args,execute=execute,collector_type=Collector)
                result=json.loads((root/'result.json').read_text('utf-8'))
                self.assertEqual(code,0 if issue in ('success','raw-smi-only') else 1,result)
                self.assertEqual(calls,[] if issue=='source-drift' else ['probe'] if issue in ('simulated-probe','unreleased-probe','environment-drift') else ['probe','observer'])
                if issue in ('success','raw-smi-only'):
                    self.assertEqual(result['diagnosticExecutionBinding']['diagnosticEnvironmentDigest'],'sha256:'+'b'*64)
                    self.assertTrue(result['diagnosticExecutionBinding']['advisoryOnly'])
                self.assertEqual(result['benchmark'],[]);self.assertEqual(result['correctness']['executedCases'],0)
                self.assertFalse((root/'measurement-phase').exists())
                self.assertEqual(result['measurementBindingScope'],'source-identity-only-not-measurement')
                self.assertNotIn('experienceEvidence',result)
                if 'measurementAudit' in result:self.assertFalse(result['measurementAudit']['usableForOptimization'])
if __name__=='__main__': unittest.main()
