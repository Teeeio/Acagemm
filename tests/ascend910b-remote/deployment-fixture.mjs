import { createHash } from 'node:crypto';
import { createDeploymentGuard, deploymentPaths, DEPLOYMENT_CONFIG, DEPLOYMENT_INSPECTION } from '../../client-runtime/ascend910b-remote/deployment-boundary.mjs';

export const sha = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
export const deploymentFixture = ({ workerId = 'cpu-worker', controllerId = 'cpu-runtime', nowMs = Date.now() } = {}) => {
  const config = {
    schema: DEPLOYMENT_CONFIG, workerId, controllerId,
    container: { id: '8e134b328e21945c0fedd0bf92350ee9d07c1d791485b596fb40da031d90ae88',
      name: 'acagemm-tilelang-replica-20261011-0713', image: 'sha256:' + 'b'.repeat(64) },
    approvedHostRoot: '/public-flash/wzp', hostProjectRoot: '/public-flash/wzp/remote-cpu-fixture',
    projectRoot: '/public-flash/wzp/remote-cpu-fixture', uid: 1000, readOnlyBinds: [],
    transport: { kind: 'ssh-streamlocal', state: 'confirmed' },
  };
  const p = deploymentPaths(config);
  config.readOnlyBinds = [{ source: p.source, destination: p.source }, { source: p.control, destination: p.control }];
  const inspection = {
    schema: DEPLOYMENT_INSPECTION, inspectedAt: new Date(nowMs - 1000).toISOString(), expiresAt: new Date(nowMs + 600000).toISOString(),
    inspect: { Id: config.container.id, Name: '/' + config.container.name, Image: config.container.image, State: { Running: true, Pid: 9999 },
      HostConfig: { ReadonlyRootfs: true, Privileged: false, PidMode: '', IpcMode: 'private', NetworkMode: 'none', CapAdd: [], CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'] },
      Mounts: [
        { Type: 'bind', Source: config.hostProjectRoot, Destination: config.projectRoot, RW: true, Propagation: 'rprivate' },
        ...config.readOnlyBinds.map(b => ({ Type: 'bind', Source: b.source, Destination: b.destination, RW: false, Propagation: 'rprivate' })),
      ] },
    host: { bootId: '00000000-0000-0000-0000-000000000001', namespaces: { mnt: 'mnt:[1]', pid: 'pid:[2]', net: 'net:[3]' },
      project: { path: config.hostProjectRoot, realPath: config.hostProjectRoot, mountPoint: '/public-flash', root: '/export',
        device: '0:45', statDevice: '45', fsType: 'nfs4', source: 'cpu-nfs:/export' } },
    namespaces: { mnt: 'mnt:[11]', pid: 'pid:[12]', net: 'net:[13]' }, containerInitStartTicks: '123456',
    transport: { kind: 'ssh-streamlocal', verified: true, socketPath: p.worker + '/worker.sock', receiptDigest: sha('CPU transport fixture only') },
  };
  const observation = {
    platform: 'linux', uid: 1000, bootId: inspection.host.bootId, initStartTicks: '123456', namespaces: structuredClone(inspection.namespaces),
    status: { Uid: '1000\t1000\t1000\t1000', CapEff: '0000000000000000', CapPrm: '0000000000000000', CapBnd: '0000000000000000', NoNewPrivs: '1', Seccomp: '2' },
    mountinfo: [
      '1 0 0:1 / / ro,relatime - overlay overlay rw',
      '2 1 0:2 / /proc rw,nosuid,nodev,noexec - proc proc rw',
      '3 1 0:3 / /dev ro,nosuid - tmpfs tmpfs ro',
      '4 3 0:4 / /dev/pts rw,nosuid,noexec - devpts devpts rw',
      '10 1 0:45 /export/wzp/remote-cpu-fixture ' + config.projectRoot + ' rw,nosuid - nfs4 cpu-nfs:/export rw',
      '11 10 0:45 /export/wzp/remote-cpu-fixture/source ' + p.source + ' ro,nosuid - nfs4 cpu-nfs:/export rw',
      '12 10 0:45 /export/wzp/remote-cpu-fixture/control ' + p.control + ' ro,nosuid - nfs4 cpu-nfs:/export rw',
    ].join('\n'),
    paths: Object.fromEntries([config.projectRoot, ...Object.values(p)].map(name => [name,
      { realPath: name, noSymlinks: true, directory: true, uid: 1000, mode: 0o40700, statDevice: '45', empty: true }])),
  };
  return { config, inspection, observation, nowMs, paths: p };
};
export const guardFromFixture = async fixture => {
  const configBytes = Buffer.from(JSON.stringify(fixture.config)), inspectionBytes = Buffer.from(JSON.stringify(fixture.inspection));
  return createDeploymentGuard({ configBytes, configDigest: sha(configBytes), inspectionBytes, inspectionDigest: sha(inspectionBytes),
    observe: async () => structuredClone(fixture.observation), now: () => fixture.nowMs });
};
export const cpuDeploymentGuard = async () => guardFromFixture(deploymentFixture());
