// Provider-neutral cancellation truth and workflow barriers. No effects.
const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
export const isExecutionReleased = (snapshot = {}) => TERMINAL.has(snapshot.status)
  && snapshot.resourceRelease?.confirmed !== false;
export const isResourceReleaseQuarantined = (release = {}) => Boolean(
  release?.blocked === true
  || release?.quarantined === true
  || ['quarantined', 'blocked'].includes(release?.status),
);

// A retirement is a permanent identity fence plus independent transport-absence
// evidence. It never declares the original process tree released or completed.
export const executionRetirementFor = (state = {}, runId) => (state.executionRetirements || []).find(item =>
  item?.schemaVersion === 'operator-studio.execution-retirement/v1' && item.runId === runId
  && item.localTransportAbsent === true && item.originalTreeExitConfirmed === false
  && item.originalProcessExitCode === null && item.originalProcessExitAt === null
  && item.remoteModelOutcome === 'unknown' && item.remoteModelCost === 'unknown'
  && /^sha256:[a-f0-9]{64}$/.test(item.receiptDigest || '') && /^sha256:[a-f0-9]{64}$/.test(item.recordDigest || '')
  && item.fence?.permanent === true && item.fence.runId === item.runId && item.fence.missionId === item.missionId
  && item.fence.noResume === true && item.fence.excludeFromCandidateAdmission === true
  && Array.isArray(item.census) && item.census.length === 2
  && item.census.every(c => c.complete === true && Number.isInteger(c.processCount) && c.processCount > 0
    && Array.isArray(c.matchingProcesses) && !c.matchingProcesses.length));
const retiredResource = (state, resource) => resource.kind === 'agent'
  && Boolean(executionRetirementFor(state, resource.id));
export const assertMissionExecutionNotRetired = (state, missionId = state?.activeMissionId) => {
  if ((state.executionRetirements || []).some(item => item.missionId === missionId && executionRetirementFor(state, item.runId)))
    throw Object.assign(new Error('This Mission execution is permanently retired; use a separately identified new Mission.'), { code: 'AGENT_EXECUTION_RETIRED', status: 409 });
};

export const pendingMissionResources = (state = {}) => [
  { kind: 'agent', id: state.agent?.runId, snapshot: state.agent },
  { kind: 'research', id: state.researchAgent?.runId, snapshot: state.researchAgent },
  { kind: 'materializer', id: state.baseline?.materializer?.runId, snapshot: state.baseline?.materializer },
  { kind: 'test', id: state.benchmark?.testTaskId, snapshot: state.benchmark },
  ...(state.iterationStats?.candidateRuns || []).map(run => ({
    kind: 'test', id: run.benchmark?.testTaskId, snapshot: run.benchmark,
  })),
].filter(({ kind, id, snapshot }) => id && !retiredResource(state, { kind, id }) && (
  ['queued', 'waiting', 'running', 'executing', 'awaiting_action', 'awaiting_approval', 'cancel_requested'].includes(snapshot?.status)
  || snapshot?.resourceRelease?.confirmed === false
)).filter((resource, index, resources) => resources.findIndex(item => item.kind === resource.kind && item.id === resource.id) === index);


const snapshotForResource = (state, { kind, id }) => {
  const snapshot = kind === 'agent' ? state.agent : kind === 'research' ? state.researchAgent
    : kind === 'materializer' ? state.baseline?.materializer : kind === 'test'
      ? (state.benchmark?.testTaskId === id ? state.benchmark
        : state.iterationStats?.candidateRuns?.find(run => run.benchmark?.testTaskId === id)?.benchmark) : null;
  return snapshot && (kind === 'test' ? snapshot.testTaskId : snapshot.runId) === id ? snapshot : null;
};

const projectReleaseSummary = (state = {}) => {
  const previous = state.workflowRecovery?.resourceRelease;
  if (!previous || !Array.isArray(previous.resources)) return previous || null;
  const resources = previous.resources.map(resource => {
    const snapshot = snapshotForResource(state, resource);
    const released = snapshot && (snapshot.resourceRelease?.confirmed === true
      || (!snapshot.resourceRelease && (isExecutionReleased(snapshot) || snapshot.status === 'complete')));
    if (!released) return resource;
    return { ...resource, ...(snapshot.resourceRelease || {}), kind: resource.kind, id: resource.id,
      confirmed: true, status: 'confirmed', reason: 'Execution resource release is confirmed.',
      nextAction: 'No action required.', error: null };
  });
  // An empty or legacy summary with `confirmed:false` has no owner evidence;
  // vacuous `[].every(...) === true` must not turn that uncertainty into a
  // release proof.
  const confirmed = resources.length > 0
    ? resources.every(resource => resource.confirmed === true)
    : previous.confirmed === true;
  const quarantined = !confirmed && (isResourceReleaseQuarantined(previous)
    || resources.some((resource) => isResourceReleaseQuarantined(resource)));
  return { ...previous, resources, confirmed,
    status: confirmed ? 'confirmed' : (previous.status === 'unconfirmed' || resources.some(resource => resource.status === 'unconfirmed')) ? 'unconfirmed' : 'pending',
    blocked: quarantined,
    quarantined,
    nextAction: confirmed ? 'All recorded execution resources have been released.' : previous.nextAction };
};

// Explicit advancement can persist this in-memory projection. Queries use the
// same calculation through resourceReleaseBarrier without mutating their input.
export const reconcileResourceRelease = (state = {}) => {
  const previous = state.workflowRecovery?.resourceRelease;
  const projected = projectReleaseSummary(state);
  const changed = Boolean(previous && JSON.stringify(previous) !== JSON.stringify(projected));
  if (changed) state.workflowRecovery = { ...state.workflowRecovery, resourceRelease: projected };
  return { state, changed };
};

export const resourceReleaseBarrier = (state = {}) => {
  const release = projectReleaseSummary(state);
  if (release && (release.confirmed === false || (release.confirmed !== true && release.status !== 'confirmed'))) {
    const everyUnconfirmedResourceRetired = Array.isArray(release.resources) && release.resources.length > 0
      && release.resources.every(resource => resource.confirmed === true || retiredResource(state, resource));
    if (!everyUnconfirmedResourceRetired) return release;
  }
  const resources = pendingMissionResources(state).filter(({ snapshot }) =>
    snapshot?.status === 'cancel_requested' || (snapshot?.resourceRelease?.confirmed === false && snapshot?.resourceRelease?.status !== 'active') || ['pending', 'unconfirmed', 'quarantined', 'blocked'].includes(snapshot?.resourceRelease?.status)
      || snapshot?.resourceRelease?.quarantined === true || snapshot?.resourceRelease?.blocked === true);
  if (!resources.length) return null;
  const quarantined = resources.some(({ snapshot }) => isResourceReleaseQuarantined(snapshot?.resourceRelease));
  return {
    confirmed: false, status: resources.some(({ snapshot }) => snapshot?.resourceRelease?.status === 'unconfirmed') ? 'unconfirmed' : 'pending',
    blocked: quarantined,
    quarantined,
    reason: 'Waiting for active execution resources to stop before another mutation.',
    nextAction: quarantined
      ? 'Resource release is quarantined; inspect the original owner before starting another run or changing its workspace.'
      : 'Inspect or retry cancellation; do not start another run or change its workspace.',
    resources: resources.map(({ kind, id, snapshot }) => ({ ...snapshot.resourceRelease, kind, id })),
  };
};

export const assertResourcesReleased = (state = {}) => {
  const barrier = resourceReleaseBarrier(state);
  if (barrier) throw Object.assign(new Error(barrier.reason || 'Execution resources have not been released.'), {
    code: 'MISSION_RESOURCE_RELEASE_PENDING', status: 409, retryable: false, details: barrier,
  });
};
