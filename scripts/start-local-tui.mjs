import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTrialEnvironment } from './windows-trial/trial.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { environment, home } = createTrialEnvironment({ mode: 'start', root });
console.log('Acagemm 当前源码预览；后续界面修改退出重开即可生效。');
console.log(`数据目录：${home}`);
const result = spawnSync(process.execPath, [path.join(root, 'tools/local-c500-tester/launcher.cjs'), '--backend', 'local-shared-gpu'], {
  cwd: root, env: environment, stdio: 'inherit', shell: false,
});
if (result.error) throw result.error;
process.exitCode = Number.isInteger(result.status) ? result.status : 1;
