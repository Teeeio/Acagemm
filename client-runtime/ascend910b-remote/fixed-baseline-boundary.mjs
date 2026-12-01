import {assertReviewedCandidateApproval} from '../reviewed-candidate-contract.mjs';
import { readFile, lstat, realpath, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeMissionTestMatrix } from '../test-spec.mjs';

export const FIXED_BASELINE_KIND = 'ascend-softmax-file-boundary/v1';
export const V3_RESULT_SHA256 = '17e2ea9f0145bd7154b57103f378e0072859fb658f3a56aa1f165e3e8d934271';
export const CONTAINER_ID = '8e134b328e21945c0fedd0bf92350ee9d07c1d791485b596fb40da031d90ae88';
const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ports = new WeakSet();
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const fail = message => Object.assign(new Error(message), { code:'ASCEND_FIXED_BASELINE_BOUNDARY_INVALID', status:409 });
const requireThat = (condition,message) => { if (!condition) throw fail(message); };
const relativeSource = 'tools/ascend910b/fixed-baseline-sources.json';
export const validateFixedBaselineSelection = (selection, config) => {
  requireThat(selection && Object.keys(selection).filter(k=>k!=='reviewedCandidate').sort().join(',') === 'kind,sourcesDigest,v3Receipt'
    && selection.kind === FIXED_BASELINE_KIND && /^sha256:[a-f0-9]{64}$/.test(selection.sourcesDigest || '')
    && selection.v3Receipt === path.posix.join(config.projectRoot,'control','v3-result.json')
    && config.container.id === CONTAINER_ID && config.uid === 0
    && config.projectRoot.startsWith('/public-flash/wzp/'),
    'Fixed baseline requires the exact original container, source digest and control/v3-result.json.');
  if(selection.reviewedCandidate) assertReviewedCandidateApproval(selection.reviewedCandidate);
  return selection;
};
export const assertFixedSoftmaxPayload = (payload, { oracleBytes, testSpec, reviewedCandidate = null }) => {
  requireThat(Number.isFinite(Date.parse(payload?.deadline)) && Date.parse(payload.deadline) > Date.now(), 'Original fixed-baseline deadline is required and cannot be reset.');
  const oracle = Buffer.from(oracleBytes).toString('utf8');
  requireThat(payload.oracleRunPy === oracle && Object.keys(payload.implementationFiles || {}).length === 0,
    'The independent reviewed oracle and empty dependency set are mandatory.');
  if(payload?.purpose === 'candidate'){
    requireThat(reviewedCandidate!==null,'Candidate execution requires explicit reviewed authorization.');
    const a=assertReviewedCandidateApproval(reviewedCandidate);
    requireThat(payload.missionId===a.missionId && payload.candidate?.id===a.candidateId
      && payload.candidate?.digest===a.patchDigest && payload.candidate?.sourceRunId===a.sourceRunId
      && typeof payload.runPy==='string' && hash(Buffer.from(payload.runPy))===a.runDigest
      && hash(oracleBytes)===a.oracleDigest,'Candidate bytes or approved Mission/generation identity changed.');
  }else requireThat(payload?.purpose==='baseline' && payload.runPy===oracle,'Only the exact reviewed baseline is admitted by default.');
  const productTestSpec = normalizeMissionTestMatrix({testSpec}).testSpec;
  requireThat((isDeepStrictEqual(payload.matrix?.testSpec,testSpec) || isDeepStrictEqual(payload.matrix?.testSpec,productTestSpec))
    && isDeepStrictEqual(payload.matrix?.environments,['Ascend910B']),
    'The complete frozen Softmax testSpec and target are required.');
  for (const [key,value] of Object.entries({correctnessCases:24,warmup:50,repeats:200,maxSettlements:8,settleTolerance:0.02})) {
    requireThat(payload.matrix[key] === undefined || payload.matrix[key] === value, 'Matrix override rejected: '+key);
  }
};
export const verifyFixedBaselinePolicy = async (config, paths) => {
  const selection = validateFixedBaselineSelection(config.policy?.fixedBaseline,config);
  requireThat(path.resolve(paths.source) === sourceRoot, 'Fixed boundary code must run from the inspected source root.');
  const manifestBytes = await readFile(path.join(paths.source,relativeSource));
  requireThat(hash(manifestBytes) === selection.sourcesDigest, 'Fixed boundary source manifest changed.');
  const manifest = JSON.parse(manifestBytes);
  requireThat(manifest.schema === 'operator-studio.ascend-fixed-baseline-sources/v1'
    && Array.isArray(manifest.files) && manifest.files.length > 5 && manifest.files.length < 64, 'Invalid source manifest.');
  const requiredSources = [
    'tools/ascend910b/file_boundary_launcher.py','tools/ascend910b/file_boundary_support.py',
    'tools/ascend910b/file_policy.py','tools/ascend910b/file-boundary-resources.json',
    'tools/ascend910b/runner.py','tools/local-c500-runner.py',
    'manual-examples/softmax-ascend910b/oracle.py','manual-examples/softmax-ascend910b/test-spec.json',
    'client-runtime/ascend910b-remote/fixed-baseline-boundary.mjs','client-runtime/local-c500-service-client.mjs',
    'client-runtime/ascend910b-remote/deployment-boundary.mjs','client-runtime/ascend910b-remote/approved-instance.mjs',
    'client-runtime/ascend910b-remote/composition.mjs','client-runtime/ascend910b-remote/worker.mjs',
  ];
  const listed = new Set(manifest.files.map(item=>item.path));
  requireThat(listed.size === manifest.files.length && requiredSources.every(name=>listed.has(name)),
    'Source manifest omits or duplicates boundary-critical files.');
  for (const item of manifest.files) {
    requireThat(typeof item.path === 'string' && !item.path.startsWith('/') && !item.path.includes('\\')
      && !item.path.split('/').some(p=>!p || p==='.' || p==='..') && /^sha256:[a-f0-9]{64}$/.test(item.digest), 'Invalid source identity.');
    const file = path.join(paths.source,item.path), stat = await lstat(file);
    requireThat(stat.isFile() && !stat.isSymbolicLink() && await realpath(file) === file
      && hash(await readFile(file)) === item.digest, 'Reviewed source drift: '+item.path);
    if (process.platform === 'linux') requireThat(stat.uid === 0 && !(stat.mode & 0o022), 'Unsafe source ownership: '+item.path);
  }
  const receipt = await readFile(selection.v3Receipt);
  requireThat(receipt.length === 267690 && hash(receipt) === 'sha256:'+V3_RESULT_SHA256,
    'The independently reviewed native v3 result bytes are absent or changed.');
  return { kind:FIXED_BASELINE_KIND,sourcesDigest:selection.sourcesDigest,v3ResultDigest:'sha256:'+V3_RESULT_SHA256 };
};
export const createFixedBaselineBoundary = async ({ config, paths, configDigest, inspectionDigest, assertBeforePrepare = null }) => {
  if (!config.policy?.fixedBaseline) return null;
  const identity = await verifyFixedBaselinePolicy(config,paths);
  const oracleBytes = await readFile(path.join(paths.source,'manual-examples/softmax-ascend910b/oracle.py'));
  const testSpec = JSON.parse(await readFile(path.join(paths.source,'manual-examples/softmax-ascend910b/test-spec.json'),'utf8'));
  const reviewedCandidate=config.policy.fixedBaseline.reviewedCandidate || null;
  const port = Object.freeze({
    kind:FIXED_BASELINE_KIND,
    assertPayload: payload => assertFixedSoftmaxPayload(payload,{oracleBytes,testSpec,reviewedCandidate}),
    async prepare(task,{control,work}) {
      if (assertBeforePrepare) await assertBeforePrepare();
      await verifyFixedBaselinePolicy(config,paths);
      assertFixedSoftmaxPayload(task.payload,{oracleBytes,testSpec,reviewedCandidate});
      requireThat(path.dirname(work) === paths.tasks && control === path.join(paths.tasks,'control',task.taskId)
        && path.basename(work) === task.taskId, 'Task/control layout is not the dedicated sibling layout.');
      await mkdir(control,{recursive:true});
      const plan = {
        schema:FIXED_BASELINE_KIND, binding:{...identity,taskId:task.taskId,configDigest,inspectionDigest,
          packageDigest:task.payload.packageDigest,admissionId:task.payload.admissionId},
        sourceRoot:paths.source,projectRoot:config.projectRoot,work,control,
        deadlineAt:task.deadlineAt,python:'/usr/local/python3.11.15/bin/python3',
        runner:path.join(paths.source,'tools/ascend910b/runner.py'),
        v3Receipt:config.policy.fixedBaseline.v3Receipt,
        expectedNamespace:'mnt:[4026548028]',
        oracleDigest:hash(oracleBytes),runDigest:hash(Buffer.from(task.payload.runPy)),purpose:task.payload.purpose,
        ...(task.payload.purpose==='candidate'?{reviewedCandidate}:{}),testSpec:structuredClone(task.payload.matrix.testSpec),
      };
      const bytes = Buffer.from(JSON.stringify(plan)+'\n'), planPath = path.join(control,'ascend-launch-plan.json');
      await writeFile(planPath,bytes,{flag:'wx',mode:0o600});
      return {planPath,planDigest:hash(bytes),binding:plan.binding,
        launcher:path.join(paths.source,'tools/ascend910b/file_boundary_launcher.py'),
        modulePath:fileURLToPath(import.meta.url),python:plan.python};
    },
  });
  ports.add(port); return port;
};
export const assertFixedBaselineBoundary = port => requireThat(ports.has(port),'A trusted fixed-baseline boundary port is required.');
export const validFixedBaselineRelease = (receipt, launch, wrapperPid) => Boolean(
  receipt?.schema === FIXED_BASELINE_KIND && receipt.planDigest === launch?.planDigest
  && isDeepStrictEqual(receipt.binding,launch?.binding) && receipt.wrapper?.pid === wrapperPid
  && receipt.directWaitCompleted === true && receipt.release?.released === true
  && receipt.release.groupScan?.members?.length === 0 && receipt.release.groupScan?.unknown?.length === 0
  && receipt.release.ownDescendantsAfterGroupCleanup?.released === true
  && receipt.release.ownDescendantsAfterGroupCleanup.scan?.children?.length === 0
  && receipt.release.ownDescendantsAfterGroupCleanup.scan?.unknown?.length === 0
);

