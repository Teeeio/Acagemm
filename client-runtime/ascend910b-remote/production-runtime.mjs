import { readFile, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../execution-package-contract.mjs';
import { connectSharedStdio, sharedConnectionArgs, buildWorkerCommand } from './putty-stdio.mjs';
import { validateDeploymentConfig } from './deployment-boundary.mjs';
import { createRemotePorts } from './ports.mjs';
import { ASCEND, fail, object } from './protocol.mjs';

export const REMOTE_RUNTIME_CONFIG = 'operator-studio.ascend-remote-runtime/v1';
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const need = (ok, message) => { if (!ok) throw fail('ASCEND_REMOTE_RUNTIME_CONFIG_INVALID', message); };
const exact = (o, keys) => object(o) && Object.keys(o).every(k => keys.includes(k));
export const validateRemoteRuntimeConfig = input => {
  need(exact(input, ['schema','connection','deployment','nodeExecutable','configDigest','inspectionDigest']), 'Unknown remote runtime fields.');
  need(input.schema === REMOTE_RUNTIME_CONFIG, 'Unsupported remote runtime configuration.');
  const deployment = validateDeploymentConfig(input.deployment);
  need(deployment.transport.kind === 'ssh-exec-stdio' && deployment.transport.state === 'confirmed', 'Remote runtime requires the explicitly verified stdio route.');
  sharedConnectionArgs(input.connection);
  buildWorkerCommand({ ...input, deployment });
  return { ...structuredClone(input), deployment };
};

// Construction and status reads never open SSH, probe a device, or advance a task.
// Only explicit port calls connect. No failed RPC is retried or redirected locally.
export const createConfiguredAscendRemoteRuntime = async ({ environment = process.env, connect = connectSharedStdio,
  readConfig = async file => {
    const stat = await lstat(file);
    need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size <= 2097152, 'A bounded regular local configuration file is required.');
    return readFile(file);
  }, now = Date.now } = {}) => {
  const file = environment.OPERATOR_ASCEND_REMOTE_CONFIG;
  if (!file) {
    need(!environment.OPERATOR_ASCEND_REMOTE_CONFIG_SHA256, 'Remote digest without remote configuration.');
    return null;
  }
  need(environment.OPERATOR_TEST_BACKEND === ASCEND.id, 'Remote opt-in requires OPERATOR_TEST_BACKEND=local-ascend910b.');
  need(!['OPERATOR_LOCAL_C500_COMMAND','OPERATOR_LOCAL_C500_MOCK','OPERATOR_LOCAL_C500_SIMULATION','OPERATOR_LOCAL_CPU']
    .some(k => environment[k] && environment[k] !== '0'), 'Remote hardware configuration cannot be combined with mock, simulation, CPU, or a custom runner.');
  const bytes = await readConfig(file), configDigest = environment.OPERATOR_ASCEND_REMOTE_CONFIG_SHA256;
  need(/^sha256:[a-f0-9]{64}$/.test(configDigest || '') && hash(bytes) === configDigest, 'Local remote configuration must match its independently pinned SHA-256.');
  let parsed;
  try { parsed = JSON.parse(bytes); } catch { throw fail('ASCEND_REMOTE_RUNTIME_CONFIG_INVALID','Invalid remote configuration JSON.'); }
  const config = validateRemoteRuntimeConfig(parsed);
  let client = null, connecting = null, qualified = null, qualifiedAt = 0, isolation = null, closed = false, lastError = null;
  const blocked = error => ({ ready:false, deviceProbed:false, liveHardware:false, publishable:false, backendId:ASCEND.id,
    code:error?.code || 'ASCEND_REMOTE_QUALIFICATION_REQUIRED', detail:error?.message || 'Explicit remote preflight is required.', details:error?.details || {} });
  const readiness = () => {
    const fresh = client && client.connected !== false && qualified && now() - qualifiedAt < 30000;
    return fresh ? { ...structuredClone(qualified), connected:true, isolation:structuredClone(isolation) }
      : { ...blocked(lastError), connected:!!client && client.connected !== false, isolation:structuredClone(isolation) };
  };
  const getClient = async () => {
    if (closed) throw fail('ASCEND_REMOTE_RUNTIME_CLOSED','Remote runtime has been shut down.');
    if (environment.OPERATOR_HARDWARE_DISABLED === '1') throw fail('HARDWARE_DISABLED','Remote connections and qualification are disabled in this CPU-only runtime.');
    if (client?.connected === false) { client = null; qualified = null; }
    if (!client) {
      connecting ||= Promise.resolve().then(() => connect(config));
      try { client = await connecting; } finally { connecting = null; }
      if (closed) { client?.close(); client = null; throw fail('ASCEND_REMOTE_RUNTIME_CLOSED','Remote runtime has been shut down.'); }
    }
    return client;
  };
  const invoke = async (method, args, options) => {
    try {
      const current = await getClient();
      if (method === 'describe') return await current.describe(options);
      if (method === 'qualify') return await current.environmentResolver.resolve(ASCEND.packagePort.environmentId, { ...args[0], ...options });
      if (['assemble','prepare','validate','verifyAdmission','reconcilePreparation','readBlob'].includes(method)) {
        const result = method === 'prepare' ? await current.packages.prepare(args[0], { ...args[1], ...options }) : await current.packages[method](...args, options);
        return method === 'readBlob' ? { base64:result.toString('base64') } : result;
      }
      return method === 'cancel' ? await current.serviceClient.cancel(args[0], { ...args[1], ...options }) : await current.serviceClient[method](...args, options);
    } catch (error) {
      lastError = error; qualified = null;
      if (/^(ASCEND_STDIO_|ASCEND_REMOTE_(TIMEOUT|ABORTED))/.test(error.code || '')) { client?.close(); client = null; }
      throw error;
    }
  };
  const ports = createRemotePorts(invoke);
  const qualify = async ({ requireExecution = true, refresh = true } = {}) => {
    try {
      const described = await ports.describe();
      need(described.workerId === config.deployment.workerId && described.controllerId === config.deployment.controllerId
        && canonicalJson(described.packageAdapter) === canonicalJson(ASCEND.adapter), 'Remote worker identity or adapter does not match.');
      isolation = described.isolation;
      need(object(isolation) && typeof isolation.candidateExecutionAllowed === 'boolean' && (isolation.candidateExecutionAllowed === false || isolation.enforced === true), 'Worker must report its inspected execution boundary.');
      const fixedBaseline = config.deployment.policy?.fixedBaseline
        && described.fixedBaselineBoundary?.kind === 'ascend-softmax-file-boundary/v1'
        && described.fixedBaselineBoundary.sourcesDigest === config.deployment.policy.fixedBaseline.sourcesDigest
        && described.fixedBaselineBoundary.v3ResultDigest === 'sha256:17e2ea9f0145bd7154b57103f378e0072859fb658f3a56aa1f165e3e8d934271';
      if (requireExecution && isolation.candidateExecutionAllowed !== true && !fixedBaseline) throw fail(isolation.code || 'ASCEND_CANDIDATE_WRITE_BOUNDARY_UNENFORCED',
        'Candidate execution is blocked by the inspected remote write boundary.', isolation);
      const env = await ports.environmentResolver.resolve(ASCEND.packagePort.environmentId, { refresh });
      need(env?.id === ASCEND.packagePort.environmentId && canonicalJson(env.target) === canonicalJson(ASCEND.target)
        && env.policy?.allowSharedHostAccelerator === true && env.policy.publishable === false, 'Exact device qualification and non-publishable policy are required.');
      qualified = { ready:isolation.candidateExecutionAllowed === true || Boolean(fixedBaseline), deviceProbed:true, liveHardware:false, publishable:false,
        backendId:ASCEND.id, environment:env, checkedAt:new Date(now()).toISOString(),
        ...(fixedBaseline ? { executionScope:'reviewed-softmax-baseline-only',fixedBaselineBoundary:structuredClone(described.fixedBaselineBoundary) } : {}),
        ...(isolation.candidateExecutionAllowed || fixedBaseline ? {} : { code:isolation.code, detail:'Trusted device probe passed; candidate execution remains blocked.', details:isolation }) };
      qualifiedAt = now(); lastError = null;
      return env;
    } catch (error) { qualified = null; lastError = error; throw error; }
  };
  const preflight = async () => {
    try { await qualify({ requireExecution:false, refresh:true }); } catch (error) { return { ...blocked(error), connected:!!client && client.connected !== false, isolation }; }
    return readiness();
  };
  const descriptor = Object.freeze({ kind:ASCEND.id, enabled:true, device:'Ascend910B', mock:false, simulation:false,
    executionMode:ASCEND.id, liveHardware:false, publishable:false, qualificationRequired:true, remote:true,
    transport:'ssh-exec-stdio', workerId:config.deployment.workerId, controllerId:config.deployment.controllerId,
    remoteConfigDigest:configDigest,
    get connected() { return !!client && client.connected !== false; }, get ready() { return readiness().ready; },
    get targetQualification() { return readiness(); } });
  return Object.freeze({ ...ports, descriptor, readiness, preflight,
    environmentResolver:Object.freeze({ resolve: async (id, options={}) => {
      if (id !== ASCEND.packagePort.environmentId) throw fail('PACKAGE_ENVIRONMENT_UNKNOWN','Remote target substitution is forbidden.');
      return qualify({ refresh:options.refresh !== false });
    } }),
    close() { closed = true; client?.close(); client = null; qualified = null; },
  });
};

export const createAscendRemoteRuntimeRoutes = ({ remote, json, readJson }) => async ({ request, response, url }) => {
  if (url.pathname !== '/api/runtime/target/preflight' || request.method !== 'POST') return false;
  const body = await readJson(request);
  if (!object(body) || Object.keys(body).length) throw fail('ASCEND_REMOTE_OPERATION_INVALID','Target preflight accepts an empty object only.',{},400);
  // Explicit trusted qualification only, never a Mission mutation, submission or test advance.
  json(response,200,{ targetQualification:await remote.preflight() });
  return true;
};
