import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {createAgentRuntime as createBaseRuntime} from '../client-runtime/agent-runtime.mjs';
export * from '../client-runtime/agent-runtime.mjs';
import {startAgentRun} from '../client-runtime/state-store.mjs';
import {workspaceDirForMission} from '../client-runtime/state-workspace.mjs';
import {createJobName,spawnJobObjectProcess,windowsCommandLine,terminateJobObject} from '../client-runtime/windows-job-object.mjs';
import {spawnPOSIXReferenceFixture,assertPOSIXFixtureRelease} from './reference-runtime-cpu-posix.mjs';

export function createAgentRuntime(options={}){
  assert.equal(process.env.OPERATOR_HARDWARE_DISABLED,'1');
  const base=createBaseRuntime(options);assert.equal(base.mode,'reference-fixture');
  const executions=new Map();
  const releaseFor=async (entry,{requirePlan=true}={})=>{
    if(!entry.receipt)return {confirmed:false,status:'active',source:'cpu-reference-fixture'};
    const receipt=entry.receipt,ready=entry.ready;
    if(entry.posix)assertPOSIXFixtureRelease(ready,receipt);
    else{
      assert.equal(receipt.jobName,ready.jobName);assert.equal(receipt.pid,ready.pid);
      assert.equal(receipt.processCreatedAt,ready.processCreatedAt);assert.equal(receipt.release,'confirmed');
      assert.equal(receipt.releaseProof.confirmed,true);assert.equal(receipt.releaseProof.activeProcessCount,0);
    }
    let plan=null;
    if(requirePlan){
      assert.equal(entry.posix?receipt.exit.exitCode:receipt.exitCode,0);
      plan=JSON.parse((await readFile(entry.stdoutPath,'utf8')).trim());
      assert.equal(plan.runId,entry.runId);assert.equal(plan.missionId,entry.missionId);
      assert.equal(plan.modelCalls,0);assert.equal(plan.gpuTasks,0);
    }
    return {confirmed:true,status:'confirmed',source:entry.posix?'posix-process-group':'windows-job-object',cpuFixture:true,
      confirmedAt:entry.posix?receipt.exit.completedAt:receipt.completedAt,runId:entry.runId,missionId:entry.missionId,
      proof:{ready,receipt,plan}};
  };
  return {...base,
    startRun:async args=>{
      const result=await base.startRun(args);assert.equal(result.handled,false);
      startAgentRun(args.state,args.goal,{reset:false});
      const runId=args.state.agent.runId,missionId=args.mission.id;
      const directory=path.join(process.env.OPERATOR_RUNTIME_DIR,'cpu-reference-fixture',runId);
      await mkdir(directory,{recursive:true});
      const releaseMarker=path.join(directory,'release.marker'),stdoutPath=path.join(directory,'stdout.log');
      const identity={kind:'cpu-reference-fixture',runId,missionId,releaseMarker};
      const posix=process.platform!=='win32';
      const job=posix?spawnPOSIXReferenceFixture({identity,directory,stdoutPath,
        cwd:workspaceDirForMission(missionId,args.mission.repository,args.mission.projectRoot)}):await spawnJobObjectProcess({filePath:process.execPath,
        arguments:windowsCommandLine([fileURLToPath(new URL('./reference-runtime-cpu-worker.mjs',import.meta.url)),JSON.stringify(identity)]),
        cwd:workspaceDirForMission(missionId,args.mission.repository,args.mission.projectRoot),stdoutPath,
        stderrPath:path.join(directory,'stderr.log'),readyPath:path.join(directory,'ready.json'),
        receiptPath:path.join(directory,'receipt.json'),tempRoot:directory,jobName:createJobName('reference-cpu'),
        env:{...process.env,OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR:'0',NODE_OPTIONS:''}});
      const entry={runId,missionId,releaseMarker,stdoutPath,job,posix,ready:await job.started,receipt:null};
      job.result.then(value=>{entry.receipt=value;},error=>{entry.error=error;});executions.set(runId,entry);
      args.state.agent.resourceRelease=await releaseFor(entry);
      return {handled:true,state:args.state};
    },
    projectState:async state=>{
      const projected=await base.projectState(state),entry=executions.get(projected.state.agent?.runId);
      if(!entry)return projected;
      assert.equal(projected.state.agent.missionId,entry.missionId);
      if(entry.error)throw entry.error;
      if(projected.state.agent.status==='awaiting_action'&&!entry.releaseRequested){
        entry.releaseRequested=true;await writeFile(entry.releaseMarker,'release owned CPU plan worker\n',{flag:'wx'});
      }
      const release=await releaseFor(entry,{requirePlan:projected.state.agent.status!=='cancelled'});
      const changed=JSON.stringify(projected.state.agent.resourceRelease)!==JSON.stringify(release);
      projected.state.agent.resourceRelease=release;
      return {...projected,changed:projected.changed||changed};
    },
    cancelRun:async args=>{
      const entry=executions.get(args.runId);if(!entry)return base.cancelRun(args);
      assert.equal(args.state.agent.runId,entry.runId);assert.equal(args.state.agent.missionId,entry.missionId);
      if(!entry.receipt){
        if(entry.posix)await entry.job.cancel();else await terminateJobObject(entry.ready.jobName);
        entry.receipt=await entry.job.result;
      }
      const release=await releaseFor(entry,{requirePlan:false});
      args.state.agent={...args.state.agent,status:'cancelled',currentAction:null,resourceRelease:release};
      return {state:args.state,result:{runId:entry.runId,status:'cancelled',resourceRelease:release}};
    },
  };
}
export const agentRuntime=createAgentRuntime();
