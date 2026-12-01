"""CPU-only CA19 construction regression; never imports or executes a GPU candidate."""
from pathlib import Path
import argparse
import importlib.util
import json
import subprocess
import types
import torch

root=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser()
parser.add_argument('--frozen-ca19',type=Path,default=root/'output/paper-async-live-20261028/corpus/CA19/01')
args=parser.parse_args()
torch.set_num_threads(4)
rendered=json.loads(subprocess.run(['node','--input-type=module','-e',
    "import {buildCapabilityTask} from './scripts/local-nvidia-harness/capability-tasks.mjs'; console.log(JSON.stringify(buildCapabilityTask('CA19',process.cwd())));"],
    cwd=root,capture_output=True,text=True,encoding='utf-8',check=True).stdout)
frozen=args.frozen_ca19
old=types.ModuleType('frozen_ca19');exec((frozen/'oracle.py').read_text(encoding='utf8'),old.__dict__);old.DEVICE='cpu'
new=types.ModuleType('new_ca19');exec(rendered['files']['oracle.py'],new.__dict__);new.DEVICE='cpu'
spec=json.loads((frozen/'mission.json').read_text(encoding='utf8'))['testMatrix']['testSpec']
assert rendered['specification']['testMatrix']['testSpec']==spec
assert new.CONFIG==old.CONFIG
loader=importlib.util.spec_from_file_location('runner',root/'tools/local-c500-runner.py')
runner=importlib.util.module_from_spec(loader);loader.loader.exec_module(runner)
rows=[]
for layout in ['ordinary','channels_last']:
    if layout=='channels_last':
        original_t=old._t
        def strided_t(shape,variant,salt=0):
            return original_t(shape,variant,salt).contiguous(memory_format=torch.channels_last)
        old._t=new._t=strided_t
    old_cases=old.get_test_cases();new_cases=new.get_test_cases()
    assert len(old_cases)==len(new_cases)==24
    assert [(c['name'],c['category']) for c in old_cases]==[(c['name'],c['category']) for c in new_cases]
    old_profiles=old.get_benchmark_inputs();new_profiles=new.get_benchmark_inputs()
    assert [p['name'] for p in new_profiles]==spec['benchmark']['requiredProfiles']
    pairs=[(a['name'],a['make_inputs'](),b['make_inputs']()) for a,b in zip(old_cases,new_cases)]
    pairs += [(a['name'],a['inputs'],b['inputs']) for a,b in zip(old_profiles,new_profiles)]
    rejected_old=0
    for name,before,after in pairs:
        for key in ['q','k','v']:
            assert torch.equal(before[key],after[key]),(layout,name,key)
            assert before[key].shape==after[key].shape and before[key].dtype==after[key].dtype
        try:runner._check_case_inputs(before,spec['correctness']['tensors'])
        except runner.InputContractError:rejected_old+=1
        bound=runner._check_case_inputs(after,spec['correctness']['tensors'])
        if name not in spec['benchmark']['requiredProfiles']:
            expected=new.reference(after);actual=new.run(after)
            assert runner._output_contract_problem(actual,spec['correctness']['tensors'],bound) is None
            runner._assert_output_close(torch,actual,expected,spec['correctness']['atol'],spec['correctness']['rtol'],{},spec['correctness']['requireCosDiffBelow'])
    assert rejected_old==(0 if layout=='ordinary' else 15),rejected_old
    rows.append({'layout':layout,'cases':24,'profiles':3,'originalContractRefusals':rejected_old,'newContractRefusals':0,'valuesEqual':True})
print(json.dumps({'passed':True,'device':'cpu','torchVersion':torch.__version__,'rows':rows}))
