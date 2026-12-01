// Pure composition descriptors. Implemented software is not hardware evidence.
const descriptor = ({ id, hardware, vendor, platform, device, runner, runtime, executionMode,
  languages, adapterId = 'python-' + id, environmentId = id, candidateSourceExtensions = ['.cpp'] }) => Object.freeze({
  id, hardware, vendor, target: Object.freeze({ platform, device }), runner, runtime, executionMode,
  adapter: Object.freeze({ id: adapterId, version: '1', languages: Object.freeze(['python']) }),
  implementationLanguages: Object.freeze(languages),
  packagePort: Object.freeze({ adapterId, language: 'python', environmentId,
    candidateEntrypoint: 'run.py', acceptanceEntrypoint: 'oracle.py',
    candidateSourceExtensions: Object.freeze(candidateSourceExtensions), checks: Object.freeze(['correctness', 'benchmark']) }),
});

export const ACCELERATOR_BACKENDS = Object.freeze([
  descriptor({
    id: 'local-metax-c500', hardware: 'C500', vendor: 'metax', platform: 'metax-maca', device: 'gpu',
    runner: 'tools/metax-c500/runner.py', runtime: 'metax-c500-runner/v1', executionMode: 'maca',
    languages: ['pytorch-python', 'mxmaca-cpp-extension', 'triton'],
    adapterId: 'python-metax-c500', environmentId: 'metax-c500', candidateSourceExtensions: ['.cu', '.cpp'],
  }),
  descriptor({
    id: 'local-ascend910b', hardware: 'Ascend910B', vendor: 'huawei', platform: 'ascend-cann', device: 'npu',
    runner: 'tools/ascend910b/runner.py', runtime: 'ascend910b-runner/v1', executionMode: 'npu',
    languages: ['pytorch-python', 'ascend-cpp-extension'],
  }),
  descriptor({
    id: 'local-musa', hardware: 'MTT S4000', vendor: 'moore-threads', platform: 'musa-mtt', device: 'gpu',
    runner: 'tools/musa/runner.py', runtime: 'musa-runner/v1', executionMode: 'gpu',
    languages: ['pytorch-python'], environmentId: 'musa-mtt', candidateSourceExtensions: [],
  }),
]);
export const findAcceleratorBackend = id => ACCELERATOR_BACKENDS.find(item => item.id === id) || null;
