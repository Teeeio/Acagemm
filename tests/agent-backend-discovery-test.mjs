import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {PassThrough,Writable} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';
import React from 'react';
import {render} from 'ink';
import {createAgentBackendInspector} from '../client-runtime/agent-backend-inspector.mjs';
import {createAgentSettingsService} from '../client-runtime/application/agent-settings-service.mjs';
import {createAgentSettingsStore} from '../client-runtime/agent-settings-store.mjs';
import {agentSettingsFields,editAgentSettings,refreshAgentSettingsDraft} from '../tools/local-c500-tester/agent-settings-form.mjs';
import {AgentSettings} from '../tools/local-c500-tester/components/AgentSettings.mjs';
import {displayWidth} from '../tools/local-c500-tester/components/chrome.mjs';

const initial={mode:'claude-code',claudeModel:'',codexModel:'',codexReasoningEffort:''};
const missing=[{id:'claude-code',label:'Claude Code',available:false,reason:'显式路径无效',command:null,authenticationChecked:false},
 {id:'codex-cli',label:'Codex CLI',available:false,reason:'未安装 Codex CLI',command:null,authenticationChecked:false}];
const fixture=callback=>async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'acagemm-agent-discovery-'));
 try{await callback(directory);}finally{assert.equal(await realpath(path.dirname(directory)),await realpath(os.tmpdir()));assert.ok(path.basename(directory).startsWith('acagemm-agent-discovery-'));await rm(directory,{recursive:true,force:true});}
};
const put=async(root,name)=>{const file=path.join(root,name);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,'fixture file: must not execute inference\n');return file;};
const forbiddenWhere=()=>{throw new Error('Metadata-resolved entries must not execute where or a CLI.');};

test('real PATH/native/npm metadata exposes physical entries without credentials or CLI execution',fixture(async root=>{
 const claude=await put(root,'claude.exe');await put(root,'codex.cmd');
 const codex=await put(root,'node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe');
 const environment={PATH:root};for(const key of ['ANTHROPIC_API_KEY','OPENAI_API_KEY','CODEX_API_KEY'])Object.defineProperty(environment,key,{get(){throw new Error('Credentials must not be read.');}});
 const result=await createAgentBackendInspector({environment,platform:'win32',whereImpl:forbiddenWhere}).discover();
 assert.deepEqual(result,[{id:'claude-code',label:'Claude Code',available:true,reason:null,command:await realpath(claude),authenticationChecked:false},
  {id:'codex-cli',label:'Codex CLI',available:true,reason:null,command:await realpath(codex),authenticationChecked:false}]);
 assert.equal(JSON.stringify(result).includes('API_KEY'),false);
}));

test('explicit missing or directory paths never fall back to installed PATH defaults',fixture(async root=>{
 await put(root,'claude.exe');const codex=await put(root,'codex.exe');
 for(const configured of [path.join(root,'missing/claude.cmd'),root,'']){
  const result=await createAgentBackendInspector({environment:{PATH:root,CLAUDE_COMMAND:configured,CODEX_COMMAND:codex},platform:'win32',whereImpl:forbiddenWhere}).discover();
  assert.equal(result[0].available,false);assert.equal(result[0].command,null);assert.match(result[0].reason,/显式路径无效|路径无效/u);assert.equal(result[1].available,true);
 }
}));

test('npm JS entry checks both interpreter and script; normal cmd entries stay metadata-only',fixture(async root=>{
 const claude=await put(root,'claude.cmd');await put(root,'codex.cmd');const entry=await put(root,'node_modules/@openai/codex/bin/codex.js');await put(root,'node.exe');
 const environment={PATH:root};const result=await createAgentBackendInspector({environment,platform:'win32',whereImpl:forbiddenWhere}).discover();
 assert.equal(result[0].command,await realpath(claude));assert.equal(result[1].command,await realpath(entry));assert.equal(result[1].authenticationChecked,false);
 await rm(path.join(root,'node.exe'));
 const unavailable=await createAgentBackendInspector({environment,platform:'win32',whereImpl:forbiddenWhere,nodeExecutable:path.join(root,'missing-node.exe')}).discover();
 assert.equal(unavailable[1].available,false);assert.match(unavailable[1].reason,/启动入口不完整/u);
}));

test('missing CLI lookup is bounded where.exe only and forwards no credential environment',async()=>{
 const calls=[];const result=await createAgentBackendInspector({environment:{PATH:'',SystemRoot:'C:/Windows',ANTHROPIC_API_KEY:'not-forwarded'},platform:'win32',
  whereImpl:(command,args,options)=>{calls.push({command,args,options});assert.match(command,/where\.exe$/iu);assert.equal(options.timeout,2000);assert.equal(options.maxBuffer,65536);assert.equal(options.shell,false);assert.equal(Object.hasOwn(options.env,'ANTHROPIC_API_KEY'),false);return{status:1,stdout:''};}}).discover();
 assert.equal(calls.length,2);assert.deepEqual(calls.map(call=>call.args),[['claude'],['codex']]);assert.ok(result.every(item=>!item.available&&item.command===null&&!item.authenticationChecked));
});

test('only available modes are selectable; empty detection preserves saved invalid mode and models',()=>{
 const document={backends:[missing[0],{...missing[1],available:true,reason:null,command:path.resolve('codex.exe')}]};
 assert.deepEqual(agentSettingsFields(initial,document)[0].options,['codex-cli']);
 const changed=editAgentSettings({settings:initial,document,key:{rightArrow:true}});assert.equal(changed.settings.mode,'codex-cli');
 const none={backends:[]},saved={...initial,mode:'codex-cli',codexModel:'retained-model'};
 assert.deepEqual(agentSettingsFields(saved,none)[0].options,[]);
 for(const key of [{rightArrow:true},{leftArrow:true}])assert.equal(editAgentSettings({settings:saved,document:none,key}).settings,saved);
 assert.equal(editAgentSettings({settings:saved,document:none,input:' '}).settings,saved);
 assert.deepEqual(refreshAgentSettingsDraft(saved,{settings:saved},{settings:saved,backends:missing}),saved);
 assert.deepEqual(agentSettingsFields(initial)[0].options,['claude-code','codex-cli']);
 assert.equal(editAgentSettings({settings:initial,key:{rightArrow:true}}).settings.mode,'codex-cli');
});

test('switching to unavailable backend preserves stored bytes, effective mode and existing clocks',fixture(async root=>{
 const file=path.join(root,'settings.json'),store=createAgentSettingsStore({file});await store.write({schemaVersion:1,revision:3,settings:initial});const before=await readFile(file);
 const clock={startedAt:'2026-10-27T12:00:00Z',expiresAt:'2026-10-27T12:30:00Z'},clockBefore=structuredClone(clock);let runtimeReads=0;
 const service=createAgentSettingsService({store,effective:initial,discoverBackends:async()=>missing,readRuntime:async()=>{runtimeReads++;return clock;}});
 const current=await service.read();assert.deepEqual(current.settings,initial);assert.deepEqual(current.backends,missing);
 await assert.rejects(service.save({settings:{...initial,mode:'codex-cli'},expectedRevision:3}),error=>error.code==='AGENT_BACKEND_UNAVAILABLE'&&error.status===400);
 assert.deepEqual(await readFile(file),before);assert.deepEqual(clock,clockBefore);assert.equal(runtimeReads,0);assert.equal((await service.read()).effective.mode,'claude-code');
 const saved=await service.save({settings:{...initial,claudeModel:'same-backend-model'},expectedRevision:3});assert.equal(saved.revision,4);assert.equal(saved.settings.mode,'claude-code');assert.equal(saved.settings.claudeModel,'same-backend-model');
 assert.equal(saved.backends[0].available,false);saved.backends[0].reason='caller mutation';assert.equal((await service.read()).backends[0].reason,'显式路径无效');
}));

test('available target switch saves, while no-port DTO keeps the legacy shape',fixture(async root=>{
 const store=createAgentSettingsStore({file:path.join(root,'settings.json')}),backends=[missing[0],{...missing[1],available:true,reason:null,command:path.resolve('codex.exe')}];
 const service=createAgentSettingsService({store,effective:initial,discoverBackends:async()=>backends});const result=await service.save({settings:{...initial,mode:'codex-cli'},expectedRevision:0});assert.equal(result.settings.mode,'codex-cli');assert.equal(result.backends[1].authenticationChecked,false);
 const legacy=createAgentSettingsService({store,effective:initial});assert.equal(Object.hasOwn(await legacy.read(),'backends'),false);
}));

const frameOf=async(document,columns=80,rows=24)=>{
 let frame='';const output=new Writable({write(chunk,_encoding,done){const value=stripVTControlCharacters(String(chunk));if(value.includes('Acagemm'))frame=value.trimEnd();done();}});
 Object.assign(output,{columns,rows,isTTY:false});const input=new PassThrough();Object.assign(input,{isTTY:true,setRawMode(){},ref(){},unref(){}});
 const ui=render(React.createElement(AgentSettings,{document,settings:document.settings,viewport:{columns,rows}}),{stdout:output,stderr:output,stdin:input,patchConsole:false,exitOnCtrlC:false});
 try{await new Promise(resolve=>setTimeout(resolve,35));return frame;}finally{ui.unmount();ui.cleanup();}
};
test('real Ink frame marks saved unavailable mode and reasons without claiming authentication',async()=>{
 const document={settings:initial,effective:initial,editable:true,restartRequired:false,backends:[missing[0],{...missing[1],available:true,reason:null,command:path.resolve('codex.exe')}]};
 const wide=await frameOf(document);assert.match(wide,/Claude Code（不可用）/u);assert.match(wide,/显式路径无效/u);assert.match(wide,/Codex CLI：入口可用 · 认证未验证/u);
 const compact=await frameOf(document,40,12);assert.match(compact,/不可用/u);assert.match(compact,/显式路径无效/u);assert.ok(compact.split('\n').every(line=>displayWidth(line)<=40));assert.ok(compact.split('\n').length<=12);
 const empty=await frameOf({...document,backends:[]},40,12);assert.match(empty,/无可用入口|未检测到可用 Agent/u);assert.match(empty,/不可用/u);
 assert.equal(document.settings.mode,'claude-code');
});