import { createHash } from 'node:crypto';
import path from 'node:path';
import { canonicalJson } from '../execution-package-contract.mjs';
import { fail } from './protocol.mjs';
const hash = value => 'sha256:' + createHash('sha256').update(typeof value === 'string' ? value : canonicalJson(value)).digest('hex');
const need = (ok,code,message) => { if(!ok)throw fail(code,message); };
const within = (p,root) => p===root || p.startsWith(root+'/');
const securityKeys=['CapEff','CapPrm','CapBnd','NoNewPrivs','Seccomp'];
// An explicit fingerprint of the already approved instance, not a grant or a
// containment claim. It cannot turn candidate execution on.
export const approvedInstanceSnapshot = ({config,inspection,observation}) => ({
  container:config.container,uid:config.uid,hostConfig:inspection.inspect.HostConfig,
  mounts:inspection.inspect.Mounts,processSecurity:Object.fromEntries(securityKeys.map(k=>[k,observation.status?.[k]])),
});
export const approvedInstanceDigest = input => hash(approvedInstanceSnapshot(input));
export const validateApprovedInstance = ({config,inspection,observation,paths,mounts}) => {
  need(inspection.inspect?.HostConfig && Array.isArray(inspection.inspect.Mounts)
    && ['Privileged','ReadonlyRootfs'].every(k=>typeof inspection.inspect.HostConfig[k]==='boolean')
    && securityKeys.slice(0,3).every(k=>/^[a-f0-9]+$/i.test(observation.status?.[k] || ''))
    && /^[01]$/.test(observation.status?.NoNewPrivs || '') && /^[012]$/.test(observation.status?.Seccomp || ''),
    'ASCEND_DEPLOYMENT_INSPECTION_INVALID','Complete observed container security fields are required.');
  need(config.policy?.candidateExecution==='blocked' && approvedInstanceDigest({config,inspection,observation})===config.policy.snapshotDigest,
    'ASCEND_APPROVED_INSTANCE_DRIFT','Actual container configuration/mounts/process security differ from the independently approved snapshot.');
  need(observation.platform==='linux' && observation.uid===config.uid
    && typeof observation.status?.Uid==='string' && observation.status.Uid.trim().split(/\s+/).length===4
    && observation.status.Uid.trim().split(/\s+/).every(v=>/^\d+$/.test(v)&&Number(v)===config.uid)
    && observation.bootId===inspection.host?.bootId && /^[a-f0-9-]{36}$/.test(observation.bootId || '')
    && observation.initStartTicks===inspection.containerInitStartTicks && /^\d+$/.test(observation.initStartTicks || ''),
    'ASCEND_DEPLOYMENT_PROCESS_MISMATCH','Actual approved-instance process identity does not match inspection.');
  for(const kind of ['mnt','pid','net']){
    const valid = value => typeof value === 'string' && /^(mnt|pid|net):\[\d+\]$/.test(value) && value.startsWith(kind+':');
    need(valid(inspection.namespaces?.[kind]) && valid(inspection.host?.namespaces?.[kind])
      && observation.namespaces?.[kind]===inspection.namespaces[kind],
      'ASCEND_DEPLOYMENT_NAMESPACE_MISMATCH','Live approved-instance namespace drifted.');
  }
  need(inspection.namespaces.mnt!==inspection.host?.namespaces?.mnt,'ASCEND_DEPLOYMENT_NAMESPACE_MISMATCH','Worker must remain in the exact container mount namespace.');
  need(inspection.nativeMountinfoDigest===hash(observation.mountinfo),'ASCEND_APPROVED_INSTANCE_DRIFT','Live mount table differs from the fresh pinned inspection.');
  const covering = p => mounts.filter(m=>m.mountPoint==='/' || within(p,m.mountPoint)).sort((a,b)=>b.mountPoint.length-a.mountPoint.length)[0];
  const fixedBaseline=Boolean(config.policy?.fixedBaseline);
  const mount=covering(config.projectRoot);
  const physical=fixedBaseline ? {statDevice:observation.paths?.[config.projectRoot]?.statDevice} : inspection.host?.project;
  if(fixedBaseline) need(mount?.fsType==='overlay' && mount.mountPoint==='/' && mount.root==='/'
    && config.projectRoot.startsWith('/public-flash/wzp/'), 'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_MISMATCH', 'Fixed baseline requires the original container root overlay, not a new host bind.');
  else need(physical?.path===config.hostProjectRoot && physical.realPath===config.hostProjectRoot
    && typeof physical.mountPoint==='string' && within(config.hostProjectRoot,physical.mountPoint)
    && typeof physical.root==='string' && physical.root.startsWith('/') && /^\d+$/.test(physical.statDevice || '')
    && mount && mount.device===physical.device && mount.source===physical.source && mount.fsType===physical.fsType
    && path.posix.join(mount.root,path.posix.relative(mount.mountPoint,config.projectRoot))
      ===path.posix.join(physical.root,path.posix.relative(physical.mountPoint,config.hostProjectRoot)),
    'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_MISMATCH','Project path does not map to the independently inspected physical host subtree.');
  for(const p of [config.projectRoot,...Object.values(paths)]){
    const entry=observation.paths?.[p];
    need(entry?.realPath===p && entry.noSymlinks===true && entry.directory===true && entry.uid===config.uid,
      'ASCEND_DEPLOYMENT_PATH_ESCAPE','Approved-instance project path is missing, symlinked, foreign-owned or escaped.');
    if(![paths.source,paths.control].includes(p)) need(covering(p)?.id===mount.id && entry.statDevice===physical.statDevice,
      'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_MISMATCH','Mutable path crosses the approved physical project subtree.');
  }
  for(const p of [config.projectRoot,paths.worker])need(Number.isSafeInteger(observation.paths[p].mode) && (observation.paths[p].mode&0o077)===0,
    'ASCEND_DEPLOYMENT_ROOT_UNSAFE','Project and worker directories must be private.');
  const writableMounts=mounts.filter(m=>m.options.includes('rw')&&!m.options.includes('ro')).map(m=>m.mountPoint);
  const risks=[
    ...(inspection.inspect.HostConfig.Privileged ? ['privileged-container'] : []),
    ...(!inspection.inspect.HostConfig.ReadonlyRootfs ? ['writable-container-rootfs'] : []),
    ...(observation.status.NoNewPrivs !== '1' ? ['no-new-privileges-disabled'] : []),
    ...(observation.status.Seccomp !== '2' ? ['seccomp-filtering-disabled'] : []),
    ...(inspection.inspect.HostConfig.IpcMode === 'host' ? ['host-ipc-namespace'] : []),
    ...(securityKeys.slice(0,3).some(k=>!/^0+$/.test(observation.status[k] || '')) ? ['nonzero-process-capabilities'] : []),
    ...(writableMounts.some(p=>!within(p,config.projectRoot)) ? ['writable-storage-outside-project'] : []),
    ...(['pid','net'].filter(k=>inspection.namespaces[k]===inspection.host?.namespaces?.[k]).map(k=>'host-'+k+'-namespace')),
  ];
  return {paths,expiresAt:inspection.expiresAt,physical:{device:mount.device,root:mount.root,source:mount.source},
    isolation:{kind:'approved-existing-instance',enforced:false,candidateExecutionAllowed:false,
      allowedOperations:['transport','qualification','package-ingestion','read','cancel','reconcile'],
      risks,writableMounts,approvedWriteRoot:config.projectRoot,
      code:'ASCEND_CANDIDATE_WRITE_BOUNDARY_UNENFORCED',
      nextAction:'Reuse this exact instance for trusted preflight/recovery only. Arbitrary candidate compilation/execution needs an already authorized process boundary that enforces writes inside the project; path validation alone cannot provide it.'}};
};
