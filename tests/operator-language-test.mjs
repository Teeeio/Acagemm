import assert from 'node:assert/strict';
import {
  assertKnownOperatorLanguage,
  isKnownOperatorLanguage,
  normalizeOperatorLanguage,
  operatorLanguageChangedRequirement,
  operatorLanguageInstruction,
  operatorLanguageOptions,
  operatorLanguageWorkspaceRequirement,
  validateOperatorLanguageCandidate,
} from '../client-runtime/operator-language.mjs';
import { fixedOperatorProfiles } from '../client-runtime/fixed-operator-profiles.mjs';

assert.deepEqual(operatorLanguageOptions.map((item) => item.id), [
  'pytorch-python',
  'triton',
  'cuda-cpp-extension',
  'mxmaca-cpp-extension',
  'ascend-cpp-extension',
]);
assert.match(operatorLanguageInstruction('triton'), /@triton\.jit/);

// T01: an unknown language must not silently become PyTorch. The projection layer
// still has to load a historical record without throwing, so it reports the
// language as unknown; the create/intake path refuses it outright.
assert.equal(normalizeOperatorLanguage('unknown').id, 'unknown');
assert.equal(normalizeOperatorLanguage('unknown').label, '未知语言');
assert.equal(isKnownOperatorLanguage('unknown'), false);
assert.equal(isKnownOperatorLanguage({ id: 'mxmaca-cpp-extension' }), true);
assert.throws(() => assertKnownOperatorLanguage('unknown'), (error) => error.code === 'GENERIC_MISSION_LANGUAGE_UNSUPPORTED' && error.status === 400);
// Declaring nothing is not the same as declaring something unrecognized: callers
// that never chose a language keep the historical PyTorch default, while a
// declared-and-unrecognized language is refused.
assert.equal(assertKnownOperatorLanguage(undefined).id, 'pytorch-python');
assert.equal(assertKnownOperatorLanguage({}).id, 'pytorch-python');
assert.equal(assertKnownOperatorLanguage('triton').id, 'triton');
// Aliases resolve to the canonical adapter, and the raw `language` a caller typed
// must resolve to the same one as the stored `id` — otherwise the validated value
// is not the value that gets used.
assert.equal(normalizeOperatorLanguage('python').id, 'pytorch-python');
assert.equal(normalizeOperatorLanguage('cuda').id, 'cuda-cpp-extension');
assert.equal(normalizeOperatorLanguage({ language: 'triton' }).id, 'triton');
assert.equal(normalizeOperatorLanguage({ id: 'triton', language: 'triton' }).id, 'triton');
assert.throws(
  () => assertKnownOperatorLanguage({ id: 'mxmaca-cpp-extension', language: 'triton' }),
  (error) => error.code === 'GENERIC_MISSION_LANGUAGE_UNSUPPORTED' && /不一致/.test(error.message),
);
// The same two cases must hold in every projection helper, not only in the strict
// intake: treating "declared nothing" as "unknown" rewrites a legacy Mission's file
// contract to an empty allow-list and rejects candidates that used to be admitted.
assert.equal(normalizeOperatorLanguage(undefined).id, 'pytorch-python');
assert.equal(normalizeOperatorLanguage({}).id, 'pytorch-python');
assert.deepEqual(operatorLanguageChangedRequirement(undefined), { files: ['run.py'], any: [], filesOnly: true });
assert.equal(validateOperatorLanguageCandidate({ changedFiles: ['run.py'], workspaceFiles: ['run.py'], entryContent: 'def run(): pass' }).passed, true);
assert.match(operatorLanguageInstruction(undefined), /PyTorch Python/);

const unknownVerdict = validateOperatorLanguageCandidate({ language: 'unknown', changedFiles: ['run.py'], workspaceFiles: ['run.py'], entryContent: 'def run(): pass' });
assert.equal(unknownVerdict.passed, false, 'a candidate under an unrecognized language contract must be refused, not accepted');
assert.equal(unknownVerdict.unknownLanguage, true);
assert.match(unknownVerdict.reason, /GENERIC_MISSION_LANGUAGE_UNSUPPORTED/);

// T02: the language adapter names the language, not the device. A generic Triton
// Mission on an NVIDIA target must not be handed C550/MXMACA instructions.
const tritonInstruction = operatorLanguageInstruction('triton');
assert.doesNotMatch(tritonInstruction, /C550|MXMACA/);
assert.doesNotMatch(operatorLanguageInstruction('pytorch-python'), /C550|MXMACA/);
assert.doesNotMatch(operatorLanguageInstruction('cuda-cpp-extension'), /C550|MXMACA/);
// The MXMACA adapter keeps its own identity: that language *is* the MXMACA route.
assert.match(operatorLanguageInstruction('mxmaca-cpp-extension'), /MXMACA/);

// Every verdict below supplies the workspace inventory, because the workspace
// requirement is the same one the prompt states (P1-5): a check that reads a list
// nobody collected would report every required file as missing.
const workspace = ['run.py'];
assert.equal(validateOperatorLanguageCandidate({ language: 'pytorch-python', changedFiles: ['run.py'], workspaceFiles: workspace, entryContent: 'def run(): pass' }).passed, true);
assert.equal(validateOperatorLanguageCandidate({ language: 'triton', changedFiles: ['run.py'], workspaceFiles: workspace, entryContent: 'def run(): pass' }).contentMismatch, true);
assert.equal(validateOperatorLanguageCandidate({ language: 'triton', changedFiles: ['run.py'], workspaceFiles: workspace, entryContent: 'import triton\n@triton.jit\ndef kernel(): pass' }).passed, true);
assert.equal(validateOperatorLanguageCandidate({ language: 'cuda-cpp-extension', changedFiles: ['run.py'], workspaceFiles: workspace, entryContent: '' }).passed, false);
assert.equal(validateOperatorLanguageCandidate({ language: 'cuda-cpp-extension', changedFiles: ['run.py', 'operator.cu'], workspaceFiles: workspace, entryContent: '' }).passed, true);
assert.deepEqual(validateOperatorLanguageCandidate({ language: 'mxmaca-cpp-extension', changedFiles: ['run.py', 'notes.txt', 'operator.cpp'], workspaceFiles: workspace, entryContent: '' }).unexpected, ['notes.txt']);

// P1-5: the workspace-existence requirement is enforced for a generic Mission, not
// only for a fixed Profile contract, and it is the same list the prompt states. The
// first round of a Mission whose workspace has no entry file is the case that used to
// pass silently while being described to the agent as mandatory.
const genericInstruction = operatorLanguageInstruction('pytorch-python');
assert.match(genericInstruction, /must exist in every complete candidate workspace: run\.py/);
assert.deepEqual(operatorLanguageWorkspaceRequirement('pytorch-python'), ['run.py']);
assert.deepEqual(operatorLanguageWorkspaceRequirement('unknown'), [], 'an unrecognized language has no file contract to enforce');
const emptyWorkspace = validateOperatorLanguageCandidate({ language: 'pytorch-python', changedFiles: ['run.py'], workspaceFiles: [], entryContent: 'def run(): pass' });
assert.equal(emptyWorkspace.passed, false, 'a workspace without the declared entry file must not be admitted');
assert.deepEqual(emptyWorkspace.missingWorkspace, ['run.py']);
assert.deepEqual(emptyWorkspace.missing, [], 'the diff itself is fine: this is a workspace gap, not a candidate gap');

// T30: the entry-content rule is a pattern match on source text, so matching it
// proves the language was declared — never that a custom kernel was built and
// executed under the fixed test contract. The verdict must say so explicitly.
const importOnly = validateOperatorLanguageCandidate({ language: 'triton', changedFiles: ['run.py'], entryContent: 'import triton\n@triton.jit\ndef kernel(): pass' });
assert.equal(importOnly.contentPatternMatched, true);
assert.equal(importOnly.contentEvidence, 'pattern_only');
assert.equal(importOnly.kernelRouteCovered, false, 'an import-only candidate must not be recorded as real coverage of the kernel route');
assert.equal(validateOperatorLanguageCandidate({ language: 'pytorch-python', changedFiles: ['run.py'], entryContent: 'def run(): pass' }).contentEvidence, 'not_required');

// T08: required-existing and required-changed are separate. The entry file is a
// build/load bridge that must exist; for the native-extension languages the diff
// must change the kernel source, so a legal kernel-only change with an untouched
// wrapper is admitted rather than forced into a meaningless bridge edit.
assert.deepEqual(operatorLanguageChangedRequirement('cuda-cpp-extension'), { files: [], any: ['operator.cu'], filesOnly: false });
assert.deepEqual(operatorLanguageChangedRequirement('pytorch-python'), { files: ['run.py'], any: [], filesOnly: true });
const kernelOnly = validateOperatorLanguageCandidate({
  language: 'cuda-cpp-extension',
  changedFiles: ['operator.cu'],
  workspaceFiles: ['run.py', 'operator.cu'],
  entryContent: '',
});
assert.equal(kernelOnly.passed, true, 'an existing, unchanged wrapper must not force a meaningless edit');
assert.deepEqual(kernelOnly.missing, []);
assert.deepEqual(kernelOnly.missingWorkspace, [], 'run.py is not in this workspace inventory check unless the contract requires it');
// The change requirement still bites: a diff that touches neither the wrapper nor
// the kernel is refused.
assert.deepEqual(validateOperatorLanguageCandidate({
  language: 'cuda-cpp-extension',
  changedFiles: ['CMakeLists.txt'],
  workspaceFiles: ['run.py', 'operator.cu'],
  entryContent: '',
}).missingAny, ['operator.cu']);
// pytorch-python keeps its single-file contract exactly as before.
assert.deepEqual(validateOperatorLanguageCandidate({ language: 'pytorch-python', changedFiles: [], workspaceFiles: ['run.py'], entryContent: 'def run(): pass' }).missing, ['run.py']);

const contractFor = (kernelFile) => ({
  allowedFiles: ['run.py', kernelFile, 'torch_ref.py', 'test_correctness.py', 'bench_perf.py', 'report.md'],
  requiredWorkspaceFiles: ['run.py', kernelFile, 'torch_ref.py', 'test_correctness.py', 'bench_perf.py', 'report.md'],
  requiredChangedFiles: ['run.py'],
  requiredChangedAny: [kernelFile],
});
for (const kernelFile of ['paged_mqa_logits.py', 'flash_mla.py']) {
  const contract = contractFor(kernelFile);
  const workspaceFiles = [...contract.requiredWorkspaceFiles];
  assert.equal(validateOperatorLanguageCandidate({ language: 'triton', changedFiles: ['run.py', kernelFile], workspaceFiles, entryContent: 'import triton\n@triton.jit\ndef kernel(): pass', contract }).passed, true);
  assert.deepEqual(validateOperatorLanguageCandidate({ language: 'triton', changedFiles: ['run.py', 'report.md'], workspaceFiles, entryContent: 'import triton', contract }).missingAny, [kernelFile]);
  assert.deepEqual(validateOperatorLanguageCandidate({ language: 'triton', changedFiles: ['run.py', kernelFile], workspaceFiles: workspaceFiles.filter((file) => file !== 'report.md'), entryContent: 'import triton', contract }).missingWorkspace, ['report.md']);
}
const mqaContract = contractFor('paged_mqa_logits.py');
assert.deepEqual(validateOperatorLanguageCandidate({ language: 'triton', changedFiles: ['run.py', 'flash_mla.py'], workspaceFiles: mqaContract.requiredWorkspaceFiles, entryContent: 'import triton', contract: mqaContract }).unexpected, ['flash_mla.py'], 'the two Mission workspaces must reject each other\'s kernel file');

// The built-in fixed Profile contracts are frozen and must not be loosened by the
// generic-path change above: each still demands a changed run.py plus its kernel
// file, and a supplied contract always overrides the adapter default.
for (const profile of fixedOperatorProfiles) {
  const contract = profile.candidateContract;
  if (!contract) continue;
  assert.deepEqual(operatorLanguageChangedRequirement('triton', contract).files, ['run.py'], `${profile.id} must keep requiring a changed run.py`);
  const workspaceFiles = [...contract.requiredWorkspaceFiles];
  const kernelOnlyInProfile = validateOperatorLanguageCandidate({
    language: 'triton',
    changedFiles: [contract.requiredChangedAny[0]],
    workspaceFiles,
    entryContent: 'import triton\n@triton.jit\ndef kernel(): pass',
    contract,
  });
  assert.equal(kernelOnlyInProfile.passed, false, `${profile.id} must still reject a candidate that leaves run.py unchanged`);
  assert.deepEqual(kernelOnlyInProfile.missing, ['run.py']);
}

// T01 at the store entry: creating a Mission is the only place the language may be
// chosen, so the refusal has to hold there too — not just in the pure adapter
// helper. This entry point had no test at all, which is how an unsupported
// language could still be pinned to PyTorch by any caller that skipped the pure
// helper. Reading an existing record stays tolerant, which is why the create path
// stores the normalized adapter rather than re-resolving it later.
const { createMissionProjectState } = await import('../client-runtime/mission-project-state.mjs');
const store = createMissionProjectState({ rootDir: '', workspaceDir: '', workspaceDirForMission: () => '', missionSourceDirFor: () => '' });
const createMission = (implementation) => {
  const state = { missions: [], projects: [], activeMissionId: null, activeProjectId: null };
  store.createMission(state, { goal: 'Optimize the declared operator', repository: 'memory', operator: 'reduce_sum', hardware: ['CPU'], implementation });
  return state.missions.find((item) => item.id === state.activeMissionId);
};
assert.equal(createMission({ id: 'triton' }).implementation.id, 'triton');
assert.equal(createMission({ language: 'cuda' }).implementation.id, 'cuda-cpp-extension');
// Declaring nothing keeps the historical PyTorch default: internal creates that
// never chose a language have nothing to be wrong about.
assert.equal(createMission(undefined).implementation.id, 'pytorch-python');
assert.throws(
  () => createMission({ language: 'rust' }),
  (error) => error.code === 'GENERIC_MISSION_LANGUAGE_UNSUPPORTED' && error.status === 400,
  'the store create path must refuse an unsupported language',
);
assert.throws(
  () => createMission({ id: 'triton', language: 'python' }),
  (error) => error.code === 'GENERIC_MISSION_LANGUAGE_UNSUPPORTED',
  'the store create path must refuse a record whose id and language disagree',
);

console.log('[operator-language] adapter selection, strict intake, language-only prompt and candidate admission passed');
