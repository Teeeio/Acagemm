import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'queue-settlement-deadline-'));
const filePath=path.join(root,'queue.jsonl'), originalWrite=fs.writeFile;
const events=[];let queue,signal,delayed=0,polls=0;
const deadlineAt=new Date(Date.now()+30000).toISOString();
const payload={requestId:'original-request',missionId:'original-mission'};
try{
 await fs.writeFile(filePath,JSON.stringify({taskId:'queue-original',remoteTaskId:'backend-original',backendId:'cpu',status:'running',payload,deadlineAt,resourceRelease:{confirmed:false},attempts:{},failures:{}})+'\n');
 fs.writeFile=async(file,data,...rest)=>{
  if(String(file).startsWith(filePath+'.')&&String(data).includes('"status":"completed"')){delayed++;await new Promise(r=>setTimeout(r,300));}
  return originalWrite(file,data,...rest);
 };syncBuiltinESMExports();
 queue=createOperatorTestQueue({filePath,backendId:'cpu',ioTimeoutMs:75,onIoTiming:e=>events.push(e),serviceClient:{
  get:async(id,options)=>{polls++;signal=options.signal;assert.equal(id,'backend-original');return {taskId:id,status:'completed',completedAt:new Date().toISOString(),resourceRelease:{confirmed:true},result:{value:7.5}};}
 }});
 const result=await queue.process();
 assert.equal(result.status,'completed');assert.equal(result.result.value,7.5);assert.equal(result.deadlineAt,deadlineAt);
 assert.equal(delayed,1);assert.equal(polls,1);assert.equal(signal.aborted,false,'Durable settlement cannot trigger a finished backend I/O deadline');
 assert.equal(events.filter(e=>e.event==='deadline').length,0);
 assert.equal(events.filter(e=>e.event==='raw-settled').length,1);
 console.log('timely backend / delayed original settlement: no false timeout, one poll, original value and clock retained; CPU only');
}finally{fs.writeFile=originalWrite;syncBuiltinESMExports();await queue?.dispose();assert.equal(path.dirname(root),os.tmpdir());assert.ok(path.basename(root).startsWith('queue-settlement-deadline-'));await fs.rm(root,{recursive:true,force:true});}
