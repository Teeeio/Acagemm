import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readLocalClaudeTransportCensus} from '../client-runtime/claude-execution-retirement.mjs';

test('native census distinguishes later pinned PID reuse while original-time pins and exact tokens still block', {skip:process.platform!=='win32'}, async()=>{
  const token='acagemm_census_identity_'+Date.now();
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)',token],{windowsHide:true,stdio:'ignore'});
  const scope={command:path.join(process.cwd(),'fixture-absent/claude.exe'),runId:'unrelated_census_fixture',threadId:'',workspace:path.join(process.cwd(),'fixture-absent-workspace'),pinnedPids:[child.pid]};
  try{
    const ordinary=await readLocalClaudeTransportCensus(scope);assert.ok(ordinary.matchingProcesses.some(item=>item.pid===child.pid));
    const older=await readLocalClaudeTransportCensus({...scope,pinnedCreatedNoLaterThan:'2000-01-01T00:00:00Z'});
    assert.equal(older.matchingProcesses.some(item=>item.pid===child.pid),false);
    assert.ok(older.reusedPinnedProcesses.some(item=>item.pid===child.pid));
    const stillOwned=await readLocalClaudeTransportCensus({...scope,pinnedCreatedNoLaterThan:new Date(Date.now()+60000).toISOString()});
    assert.ok(stillOwned.matchingProcesses.some(item=>item.pid===child.pid));
    const tokenMatch=await readLocalClaudeTransportCensus({...scope,runId:token,pinnedCreatedNoLaterThan:'2000-01-01T00:00:00Z'});
    assert.ok(tokenMatch.matchingProcesses.some(item=>item.pid===child.pid));
  }finally{const closed=once(child,'close');child.kill();await closed;}
});
