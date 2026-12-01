"""CPU/fake-port checks. Never calls native ACL/UAC/profile or model/GPU APIs."""
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

source = Path(__file__).resolve().parents[1]/'client-runtime'/'appcontainer-provisioning.py'
spec = importlib.util.spec_from_file_location('provisioning', source)
P = importlib.util.module_from_spec(spec)
spec.loader.exec_module(P)
batch_source=source.with_name('appcontainer-probe-batch.py')
batch_spec=importlib.util.spec_from_file_location('probe_batch',batch_source)
B=importlib.util.module_from_spec(batch_spec)
batch_spec.loader.exec_module(B)
SID = 'S-1-15-2-1-2-3-4-5-6-7'
RELEASE = {'source':'windows-job-object','jobName':'fixture-job','pid':42,'processCreatedAt':'fixture-creation',
           'confirmed':True,'activeProcessCount':0}

def fingerprint(aces):
    return hashlib.sha256(json.dumps(aces).encode()).hexdigest()

class FakeAcl:
    def __init__(self):
        self.files={}
        self.writes=[]
        self.fail_grant=None
        self.fail_revoke=None
        self.deny_dac=None
        for i in range(4):
            aces=[{'sid':'ordinary-user','type':0,'mask':0x1301bf,'flags':16,'raw':'original'}]
            self.files[str(i)]={'identity':{'device':1,'fileId':i},'ownerSid':'owner',
              'reparse':False,'directory':False,'nullDacl':False,'unparsedTypes':[],
              'aces':aces,'fingerprint':fingerprint(aces)}
    def snapshot(self,path): return copy.deepcopy(self.files[path])
    def has_write_dac(self,path): return path!=self.deny_dac
    def grant_read(self,path,sid):
        self.writes.append(('grant',path))
        self.files[path]['aces'].insert(0,{'sid':sid,'type':0,'mask':P.READ_MASK,'flags':0,'raw':'temporary'})
        self.files[path]['fingerprint']=fingerprint(self.files[path]['aces'])
        return {'winerror':5 if path==self.fail_grant else 0}
    def revoke_read(self,path,sid):
        self.writes.append(('revoke',path))
        if path==self.fail_revoke: return {'winerror':5}
        self.files[path]['aces']=[a for a in self.files[path]['aces'] if a['sid']!=sid]
        self.files[path]['fingerprint']=fingerprint(self.files[path]['aces'])
        return {'winerror':0}
    def plan(self):
        return {'schemaVersion':'operator-studio.acl-transaction/v1','approvalRef':'fixture-only',
          'transactionId':'fixture-transaction','packageSid':SID,'targets':[
          {'path':p,'identity':v['identity'],'beforeFingerprint':v['fingerprint']} for p,v in self.files.items()]}

class FakeObserver:
    def __init__(self,exit_code=0): self.code=exit_code;self.saved=[];self.retained=[]
    def identity(self,h): return {'pid':42,'processCreatedAt':'fixture-created'}
    def exit_code(self,h): return self.code
    def save(self,r): self.saved.append(copy.deepcopy(r))
    def retain(self,h,r): self.retained.append((h,copy.deepcopy(r)))

class FakeRunner:
    def __init__(self,wait=0,cancel=False):
        self.wait,self.cancel,self.closed=wait,cancel,[]
        self._kernel32=SimpleNamespace(WaitForSingleObject=lambda h,ms:self.wait,
                                      CloseHandle=lambda h:self.closed.append(h))
    def run_elevated_python(self,source,**kwargs):
        if self.cancel: raise OSError(1223,'WinError 1223 cancelled or no desktop')
        self._kernel32.WaitForSingleObject(123,60)
        self._kernel32.CloseHandle(123)
        return {'state':'granted'}

class Tests(unittest.TestCase):
    def transaction(self,port,save=lambda x:None,journal=None,plan=None):
        return P.NarrowAclTransaction(plan or port.plan(),port,save,journal)
    def test_all_target_preflight_precedes_any_mutation(self):
        port=FakeAcl();port.deny_dac='3'
        with self.assertRaises(P.ProvisioningBlocked) as result: self.transaction(port).grant()
        self.assertEqual(result.exception.code,'ACL_PROVISIONING_PERMISSION_REQUIRED')
        self.assertEqual(port.writes,[])
    def test_partial_failure_after_real_fake_delta_rolls_back_both_touched_files(self):
        port=FakeAcl();before=copy.deepcopy(port.files);port.fail_grant='1'
        receipt=self.transaction(port).grant()
        self.assertEqual(receipt['state'],'grant-failed-rolled-back')
        self.assertEqual(port.files,before)
        self.assertEqual(port.writes,[('grant','0'),('grant','1'),('revoke','1'),('revoke','0')])
    def test_revoke_failure_preserves_durable_state_and_explicit_recovery(self):
        port=FakeAcl();plan=port.plan();before=copy.deepcopy(port.files)
        with tempfile.TemporaryDirectory() as tmp:
            journal_path=Path(tmp)/'journal.json'
            tx=self.transaction(port,lambda value:P.atomic_json(journal_path,value),plan=plan)
            self.assertEqual(tx.grant()['state'],'granted')
            tx.claim_consumer()
            port.fail_revoke='2'
            self.assertEqual(tx.cleanup(RELEASE)['state'],'cleanup-required')
            stored=json.loads(journal_path.read_text(encoding='utf-8'))
            self.assertEqual(stored['state'],'cleanup-required')
            port.fail_revoke=None
            recovered=self.transaction(port,lambda value:P.atomic_json(journal_path,value),stored,plan)
            self.assertEqual(recovered.cleanup(RELEASE)['state'],'clean')
            self.assertEqual(port.files,before)
            self.assertEqual(sum(kind=='grant' for kind,_ in port.writes),4)
    def test_unknown_release_and_foreign_acl_drift_never_grant_clean(self):
        port=FakeAcl();tx=self.transaction(port);tx.grant()
        tx.claim_consumer()
        with self.assertRaises(P.ProvisioningBlocked): tx.cleanup({'confirmed':False,'activeProcessCount':0})
        port.files['0']['aces'].append({'sid':'other','type':0,'mask':1,'flags':0,'raw':'foreign'})
        receipt=tx.cleanup(RELEASE)
        self.assertEqual(receipt['state'],'cleanup-required')
        self.assertNotIn(('revoke','0'),port.writes)
    def test_timeout_with_result_file_and_live_process_is_not_terminated(self):
        runner=FakeRunner(wait=258);observer=FakeObserver(exit_code=259)
        with self.assertRaises(P.ProvisioningBlocked) as result:
            P.observed_uac_call(runner,observer,'fixture','unused')
        self.assertEqual(result.exception.code,'UAC_PROCESS_RELEASE_UNKNOWN')
        self.assertFalse(result.exception.receipt['terminated'])
        self.assertEqual(result.exception.receipt['waitResult'],258)
        self.assertEqual(runner.closed,[])
        self.assertEqual(len(observer.retained),1)
    def test_signaled_still_active_and_failed_wait_do_not_prove_termination(self):
        for wait,exit_code in [(0,259),(0xffffffff,0)]:
            with self.subTest(wait=wait):
                observer=FakeObserver(exit_code);runner=FakeRunner(wait)
                with self.assertRaises(P.ProvisioningBlocked):
                    P.observed_uac_call(runner,observer,'fixture','unused')
                self.assertFalse(observer.saved[-1]['terminated'])
                self.assertEqual(runner.closed,[])
    def test_uac_cancel_is_structured_no_process_or_security_work(self):
        runner=FakeRunner(cancel=True);observer=FakeObserver()
        with self.assertRaises(P.ProvisioningBlocked) as result:
            P.observed_uac_call(runner,observer,'fixture','unused')
        self.assertEqual(result.exception.code,'UAC_CANCELLED')
        self.assertIsNone(result.exception.receipt['pid'])
        self.assertFalse(result.exception.receipt['terminated'])
        self.assertEqual(runner.closed,[])
    def test_exit_code_and_matched_identity_required_for_success(self):
        good=P.observed_uac_call(FakeRunner(),FakeObserver(),'fixture','unused')
        self.assertTrue(good['process']['terminated'])
        observer=FakeObserver(1)
        with self.assertRaises(P.ProvisioningBlocked) as result:
            P.observed_uac_call(FakeRunner(),observer,'fixture','unused')
        self.assertEqual(result.exception.code,'UAC_HELPER_FAILED')
        self.assertTrue(observer.saved[-1]['terminated'])

    def test_unused_completed_grant_can_cleanup_without_inventing_a_child_pid(self):
        port=FakeAcl();before=copy.deepcopy(port.files);tx=self.transaction(port)
        tx.grant()
        self.assertEqual(tx.cleanup({'source':'not-started','confirmed':True,'activeProcessCount':0})['state'],'clean')
        self.assertEqual(port.files,before)

    def test_batch_order_no_retry_and_cleanup_barriers(self):
        packet={'batchId':'fixture','budget':{'totalSeconds':240,'cleanupReserveSeconds':30}}
        class Backend:
            def __init__(self,fail=None): self.calls=[];self.fail=fail
            def preflight(self): self.calls.append('preflight')
            def create_profile(self): self.calls.append('create');return True
            def grant(self):
                self.calls.append('grant')
                if self.fail=='timeout': raise P.ProvisioningBlocked('UAC_PROCESS_RELEASE_UNKNOWN','timeout',{'pid':42,'state':'active','terminated':False})
                if self.fail=='cancel': raise P.ProvisioningBlocked('UAC_CANCELLED','cancel',{'state':'cancelled','launched':False,'terminated':False})
                return {'process':{'terminated':True},'payload':{'state':'granted'}}
            def probe(self): self.calls.append('probe');return {'passed':self.fail!='probe','release':RELEASE}
            def release_observation(self): return {'source':'not-started','confirmed':True,'activeProcessCount':0}
            def revoke(self,release):
                self.calls.append('revoke')
                if self.fail=='revoke': raise P.ProvisioningBlocked('ACL_REVOKE_FAILED','denied')
                return {'process':{'terminated':True},'payload':{'state':'clean'}}
            def verify_original(self): return True
            def delete_profile(self): self.calls.append('delete');return True
        expected={'ok':('completed',['preflight','create','grant','probe','revoke','delete']),
                  'timeout':('cleanup-required',['preflight','create','grant']),
                  'cancel':('blocked',['preflight','create','grant','delete']),
                  'probe':('blocked',['preflight','create','grant','probe','revoke','delete']),
                  'revoke':('cleanup-required',['preflight','create','grant','probe','revoke'])}
        for fail,(status,calls) in expected.items():
            with self.subTest(fail=fail):
                backend=Backend(fail)
                result=B.run_batch(packet,backend,lambda value:None)
                self.assertEqual(result['status'],status)
                self.assertEqual(backend.calls,calls)

if __name__=='__main__': unittest.main()
