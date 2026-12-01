// Contract doubles only. This does not claim an actual POSIX process-group run.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assertPOSIXFixtureRelease} from './reference-runtime-cpu-posix.mjs';
const fixture=()=>({ready:{claim:{platform:'linux',pid:431,supervisorPid:430,ownerId:'test-owner',
  processGroupId:431,sessionId:431,processGroupSignal:'negative-pid',spawnedAt:'2026-10-09T00:00:00Z'}},
  receipt:{exit:{ownerId:'test-owner',pid:431,supervisorPid:430,platform:'linux',processGroupId:431,sessionId:431,
    closed:true,completedAt:'2026-10-09T00:00:01Z',resourceRelease:{confirmed:true,status:'confirmed'}}}});
test('POSIX fixture consumes the original bound group receipt without Windows counters',()=>{
  const {ready,receipt}=fixture();assert.equal(assertPOSIXFixtureRelease(ready,receipt),receipt.exit);
  assert.equal(receipt.exit.releaseProof,undefined);
});
for(const [name,mutate] of [
  ['foreign owner',value=>value.receipt.exit.ownerId='foreign'],
  ['foreign supervisor',value=>value.receipt.exit.supervisorPid++],
  ['foreign group leader',value=>value.receipt.exit.pid++],
  ['foreign group',value=>value.receipt.exit.processGroupId++],
  ['foreign session',value=>value.receipt.exit.sessionId++],
  ['missing actual close',value=>value.receipt.exit.closed=false],
  ['unconfirmed group release',value=>value.receipt.exit.resourceRelease.confirmed=false],
  ['unstarted task',value=>value.ready.claim.pid=null],
  ['wrong signal scope',value=>value.ready.claim.processGroupSignal='pid-only'],
])test(`POSIX fixture rejects ${name}`,()=>{
  const value=fixture();mutate(value);assert.throws(()=>assertPOSIXFixtureRelease(value.ready,value.receipt));
});
