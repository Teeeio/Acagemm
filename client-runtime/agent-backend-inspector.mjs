import {statSync,realpathSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {resolveCliInvocation} from './cli-command.mjs';

// Installed-entry discovery only: never starts a CLI, reads credentials or checks authentication.
export const createAgentBackendInspector = ({environment=process.env,platform=process.platform,
  statImpl=statSync,realpathImpl=realpathSync.native,whereImpl=spawnSync,nodeExecutable=process.execPath}={}) => {
  const file = value => {
    try { return statImpl(value).isFile(); }
    catch(error) { if(error.code==='ENOENT'||error.code==='ENOTDIR')return false; throw error; }
  };
  const searchPath=String(environment.PATH ?? environment.Path ?? environment.path ?? '');
  const directories=searchPath.split(platform==='win32'?';':':').filter(Boolean).map(value=>value.replace(/^"|"$/gu,''));
  const systemRoot=environment.SystemRoot||environment.SYSTEMROOT||environment.WINDIR||'C:/Windows';
  const where = (_command,args) => whereImpl(path.join(systemRoot,'System32/where.exe'),args,
    {encoding:'utf8',windowsHide:true,shell:false,timeout:2000,maxBuffer:65536,
      env:{PATH:searchPath,PATHEXT:'.EXE;.CMD',SystemRoot:systemRoot,WINDIR:systemRoot}});
  const locate = requested => {
    if(path.isAbsolute(requested)||/[\\/]/u.test(requested))return file(path.resolve(requested))?path.resolve(requested):null;
    const names=platform==='win32'&&!path.extname(requested)?[`${requested}.exe`,`${requested}.cmd`,requested]:[requested];
    for(const directory of directories)for(const name of names){const candidate=path.resolve(directory,name);if(file(candidate))return candidate;}
    if(platform==='win32'){
      const result=where('where.exe',[requested]);
      if(result.status===0)for(const value of String(result.stdout||'').split(/\r?\n/u).map(line=>line.trim()).filter(Boolean))if(path.isAbsolute(value)&&file(value))return value;
    }
    return null;
  };
  const discover = async () => [
    {id:'claude-code',label:'Claude Code',provider:'claude',variable:'CLAUDE_COMMAND'},
    {id:'codex-cli',label:'Codex CLI',provider:'codex',variable:'CODEX_COMMAND'},
  ].map(({id,label,provider,variable})=>{
    const explicit=typeof environment[variable]==='string';
    const requested=String(explicit?environment[variable]:provider).trim();
    const unavailable=reason=>({id,label,available:false,reason,command:null,authenticationChecked:false});
    if(!requested)return unavailable(`${variable} 显式路径无效。`);
    try {
      const entry=locate(requested);
      if(!entry)return unavailable(explicit?`${variable} 指定入口不存在或路径无效。`:`未安装或未加入 PATH，请安装 ${label}。`);
      const invocation=resolveCliInvocation({provider,configuredCommand:entry,platform,whereImpl:where,existsImpl:file,nodeExecutable});
      if(!path.isAbsolute(invocation.command)||!file(invocation.command)||invocation.prefixArgs.some(argument=>!file(argument)))return unavailable(`${label} 的启动入口不完整。`);
      if(platform!=='win32'&&(statImpl(invocation.command).mode&0o111)===0)return unavailable(`${label} 入口没有执行权限。`);
      const command=realpathImpl(invocation.prefixArgs[0]||invocation.command);
      return{id,label,available:true,reason:null,command,authenticationChecked:false};
    }catch{return unavailable(`${label} 入口无法读取，尚未确认可用。`);}
  });
  return {discover};
};