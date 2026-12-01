import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { windowsCommandLine, terminateJobObject, preflightIndependentSupervisor } from '../client-runtime/windows-job-object.mjs';
import { inspectClaudeProcess } from '../client-runtime/claude-process-supervisor.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const parse = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
const readJson = file => readFile(file).then(parse);
const wait = async read => {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) { try { const value = await read(); if (value) return value; } catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e; } await delay(50); }
  throw new Error('Owned CPU fixture did not produce its bound observation');
};
const exists = file => access(file).then(() => true, () => false);

async function fixture({ name, old = false, breakaway = true }) {
  const root = await mkdtemp(path.join(repo, '.tmp-real-agent/acagemm-assessment-20261009/lifetime-'));
  const outerName = `Local\\Acagemm-Lifetime-${name}-${process.pid}-${Date.now()}`;
  const helperSource = await readFile(path.join(repo, 'client-runtime/windows-job-object-helper.ps1'), 'utf8');
  const helperPath = path.join(root, 'outer-helper.ps1');
  // This extra permission belongs only to this fixture's own enclosing Job.
  // Production target Jobs remain KILL_ON_JOB_CLOSE without breakaway rights.
  await writeFile(helperPath, breakaway ? helperSource.replace('limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;',
    'limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | 0x00000800;') : helperSource, { flag: 'wx' });
  let jobModule = pathToFileURL(path.join(repo, 'client-runtime/windows-job-object.mjs')).href;
  const runId = `claude_LIFETIME_${name}`, missionId = `MIS_LIFETIME_${name}`;
  const runsDir = path.join(root, 'runs'), marker = path.join(root, 'target-started.txt');
  const ownerScript = path.join(root, 'owner.mjs');
  const supervisorModule = pathToFileURL(path.join(repo, 'client-runtime/claude-process-supervisor.mjs')).href;
  const targetCode = `require('node:fs').writeFileSync(${JSON.stringify(marker)},'owned CPU fixture');setInterval(()=>{},1000);`;
  await writeFile(ownerScript, `import{mkdir,writeFile}from'node:fs/promises';import{createClaudeProcessIdentity,startClaudeSupervisedProcess}from${JSON.stringify(supervisorModule)};import{spawnJobObjectProcess}from${JSON.stringify(jobModule)};
const root=${JSON.stringify(root)},runsDir=${JSON.stringify(runsDir)},runId=${JSON.stringify(runId)},missionId=${JSON.stringify(missionId)};
await mkdir(runsDir,{recursive:true});const record={runId,missionId,status:'running',process:createClaudeProcessIdentity({runsDir,runId,missionId})};const persist=()=>writeFile(runsDir+'/'+runId+'.json',JSON.stringify(record));await persist();
const child=startClaudeSupervisedProcess({identity:record.process,command:process.execPath,args:['-e',${JSON.stringify(targetCode)}],cwd:root,environment:{...process.env,OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR:${JSON.stringify(old ? '0' : '1')}},stdinText:'',spawnJobObjectImpl:spawnJobObjectProcess,onIdentity:async identity=>{record.process=identity;await persist();}});
try{await child.ready;await writeFile(root+'/inner-started.json',JSON.stringify(record));setInterval(()=>{},1000);}catch(e){await writeFile(root+'/start-refused.json',JSON.stringify({code:e.code,message:e.message,process:record.process}));await child.settled.catch(()=>{});process.exit(0);}
`, { flag: 'wx' });
  const outerReady = path.join(root, 'outer-ready.json'), outerReceipt = path.join(root, 'outer-receipt.json');
  const config = { filePath: process.execPath, arguments: windowsCommandLine([ownerScript]), cwd: root, jobName: outerName,
    stdoutPath: path.join(root, 'outer.stdout'), stderrPath: path.join(root, 'outer.stderr'), stdinPath: '',
    readyPath: outerReady, receiptPath: outerReceipt, ownerPid: process.pid, ownerRequestedAt: new Date().toISOString() };
  const configPath = path.join(root, 'outer-config.txt');
  await writeFile(configPath, Object.entries(config).map(([k,v]) => `${k}=${Buffer.from(String(v)).toString('base64')}`).join('\n'), { flag: 'wx' });
  const helper = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', helperPath, '-Action', 'start', '-Config', configPath],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; helper.stdout.resume(); helper.stderr.on('data', b => { stderr += b; });
  const completed = new Promise((resolve,reject) => { helper.once('error',reject); helper.once('close', code => code === 0 ? resolve() : reject(new Error(stderr))); });
  completed.catch(() => {});
  return { root, runsDir, runId, missionId, marker, outerName, outerReady, outerReceipt, completed };
}

test('enclosing tool Job loss reproduces missing receipt without inventing release', { skip: process.platform !== 'win32' }, async () => {
  for (const old of [true]) {
    const f = await fixture({ name: old ? 'BEFORE' : 'AFTER', old });
    let record;
    try {
      await wait(() => readJson(f.outerReady));
      record = await wait(() => readJson(path.join(f.root, 'inner-started.json')));
      await wait(() => exists(f.marker));
      assert.equal(await exists(f.marker), true);
      if (!old) assert.equal(record.process.supervision.outsideInheritedJobs, true);
      await terminateJobObject(f.outerName);
      await f.completed;
      const outer = await readJson(f.outerReceipt);
      assert.equal(outer.releaseProof.activeProcessCount, 0);
      let inspection;
      if (old) {
        inspection = await inspectClaudeProcess({ record, runsDir: f.runsDir });
        assert.equal(inspection.code, 'CLAUDE_PROCESS_EXIT_RECEIPT_MISSING');
        assert.equal(inspection.confirmed, false);
      } else {
        await wait(() => readJson(record.process.receiptPath));
        inspection = await inspectClaudeProcess({ record, runsDir: f.runsDir });
        assert.equal(inspection.confirmed, true);
        assert.equal(inspection.receipt.releaseProof.ownerLost, true);
        assert.equal(inspection.receipt.releaseProof.activeProcessCount, 0);
        assert.equal(inspection.receipt.jobName, record.process.jobName);
        assert.equal(inspection.receipt.pid, record.process.pid);
        assert.equal(inspection.receipt.processCreatedAt, record.process.processCreatedAt);
      }
      const evidence = { fixture: old ? 'before_outer_job_loss' : 'after_outer_job_loss', root: f.root,
        outer, process: record.process, inspection, paidModels: 0, gpuTasks: 0 };
      await writeFile(path.join(f.root, 'comparison.json'), JSON.stringify(evidence, null, 2), { flag: 'wx' });
      console.log(JSON.stringify({ fixture: evidence.fixture, root: f.root, releaseConfirmed: inspection.confirmed,
        targetPid: record.process.pid, supervisorPid: record.process.supervisorPid, paidModels: 0, gpuTasks: 0 }));
    } finally { await terminateJobObject(f.outerName).catch(() => {}); }
  }
});

test('strict CPU admission proves lifetime or blocks before provider/GPU work', { skip: process.platform !== 'win32' }, async () => {
  const observation = await preflightIndependentSupervisor({ environment: { OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR: '1' },
    tempRoot: path.join(repo, '.tmp-real-agent/acagemm-assessment-20261009') });
  if (observation.ready) {
    assert.equal(observation.supervision.outsideInheritedJobs, true);
    const f = await fixture({ name: 'AFTER', old: false });
    try {
      await wait(() => readJson(f.outerReady));
      const record = await wait(() => readJson(path.join(f.root, 'inner-started.json')));
      await terminateJobObject(f.outerName); await f.completed;
      await wait(() => readJson(record.process.receiptPath));
      const inspection = await inspectClaudeProcess({ record, runsDir: f.runsDir });
      assert.equal(inspection.confirmed, true); assert.equal(inspection.receipt.releaseProof.ownerLost, true);
      await writeFile(path.join(f.root, 'comparison.json'), JSON.stringify({ record, inspection }, null, 2), { flag: 'wx' });
    } finally { await terminateJobObject(f.outerName).catch(() => {}); }
  } else {
    assert.equal(observation.code, 'PROCESS_BOUNDARY_SUPERVISOR_LIFETIME_UNAVAILABLE');
  }
  console.log(JSON.stringify({ fixture: 'strict_lifetime_admission', observation, paidModels: 0, gpuTasks: 0 }));
});

test('enclosing Job without breakaway blocks before target execution', { skip: process.platform !== 'win32' }, async () => {
  const f = await fixture({ name: 'DENIED', breakaway: false });
  try {
    await wait(() => readJson(f.outerReady));
    const refused = await wait(() => readJson(path.join(f.root, 'start-refused.json')));
    await f.completed;
    assert.match(refused.message, /Supervisor (?:breakaway CreateProcess|remains in an inherited Job)/);
    assert.equal(refused.process.pid, null);
    assert.equal(await exists(f.marker), false);
    const outer = await readJson(f.outerReceipt); assert.equal(outer.releaseProof.activeProcessCount, 0);
    await writeFile(path.join(f.root, 'refusal.json'), JSON.stringify({ refused, outer, paidModels: 0, gpuTasks: 0 }, null, 2), { flag: 'wx' });
    console.log(JSON.stringify({ fixture: 'breakaway_denied_no_target', root: f.root, paidModels: 0, gpuTasks: 0 }));
  } finally { await terminateJobObject(f.outerName).catch(() => {}); }
});
