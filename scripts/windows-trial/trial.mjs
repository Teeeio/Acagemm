import { createReadStream, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.dirname(fileURLToPath(import.meta.url));
const modes = new Set(['start', 'check']);
const isFile = (file) => {
  try { return statSync(file).isFile(); } catch { return false; }
};

export function parseArguments(args) {
  const mode = !args.length || args[0] === '--snapshot' ? 'start' : args[0];
  const rest = args[0] === '--snapshot' ? args : args.slice(1);
  if (!modes.has(mode) || rest.some((arg) => arg !== '--snapshot')
    || rest.length > 1 || (mode === 'check' && rest.length)) {
    throw new Error('用法：trial.mjs [start] [--snapshot]，或 trial.mjs check。');
  }
  return { mode, snapshot: rest.includes('--snapshot') };
}

// Windows treats environment names case-insensitively; Node passes only one PATH.
export function withBundledNodePath(environment, nodeDirectory) {
  const result = { ...environment };
  const entries = [];
  const seen = new Set();
  for (const value of [nodeDirectory, ...Object.entries(environment)
    .filter(([key]) => key.toLowerCase() === 'path').flatMap(([, value]) => String(value || '').split(';'))]) {
    const entry = value.trim();
    if (!entry || seen.has(entry.toLowerCase())) continue;
    seen.add(entry.toLowerCase());
    entries.push(entry);
  }
  for (const key of Object.keys(result)) if (key.toLowerCase() === 'path') delete result[key];
  result.PATH = entries.join(';');
  return result;
}

function lookupExecutable(name, environment) {
  const systemRoot = environment.SystemRoot || environment.SYSTEMROOT || environment.WINDIR || 'C:\\Windows';
  const result = spawnSync(path.join(systemRoot, 'System32', 'where.exe'), [name], {
    env: environment, encoding: 'utf8', windowsHide: true, shell: false, timeout: 5_000,
  });
  if (result.error || result.status !== 0) return null;
  return String(result.stdout || '').split(/\r?\n/).map((line) => line.trim())
    .find((entry) => path.isAbsolute(entry) && isFile(entry)) || null;
}

function explicitCommandExists(command, environment) {
  if (path.isAbsolute(command)) return isFile(command);
  if (/[\\/]/.test(command)) return isFile(path.resolve(packageRoot, 'app', command));
  const extensions = path.extname(command) ? [''] : ['', '.exe', '.cmd', '.bat'];
  return String(environment.PATH || '').split(';').filter(Boolean)
    .some((directory) => extensions.some((extension) => isFile(path.join(directory.replace(/^"|"$/g, ''), command + extension))));
}

function discoverAgent(provider, environment) {
  const key = provider === 'claude' ? 'CLAUDE_COMMAND' : 'CODEX_COMMAND';
  if (typeof environment[key] === 'string' && environment[key].trim()) {
    return { command: environment[key], exists: explicitCommandExists(environment[key], environment), explicit: true };
  }
  const command = lookupExecutable(`${provider}.exe`, environment)
    || lookupExecutable(`${provider}.cmd`, environment);
  return { command, exists: Boolean(command), explicit: false };
}

const hashFile = async (file) => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
};

export async function verifyManifest(root = packageRoot) {
  let manifest;
  try { manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8')); }
  catch { throw new Error('无法读取 manifest.json；请重新解压完整试用包。'); }
  if (manifest?.format !== 1 || manifest.platform !== 'win32' || manifest.arch !== 'x64'
    || !Array.isArray(manifest.files) || !manifest.files.length) {
    throw new Error('分发包清单格式不受支持。');
  }
  const failures = [];
  const names = new Set();
  const canonicalRoot = realpathSync(root);
  let checked = 0;
  for (const item of manifest.files) {
    const relative = item?.path;
    if (typeof relative !== 'string' || !relative || relative.includes('\\')
      || relative.includes(':') || relative.includes('\0') || path.posix.isAbsolute(relative)
      || relative.split('/').some((part) => !part || part === '.' || part === '..')
      || names.has(relative.toLowerCase()) || !Number.isSafeInteger(item.bytes) || item.bytes < 0
      || !/^[a-f0-9]{64}$/i.test(item.sha256 || '')) {
      failures.push('清单含无效或重复的文件项。');
      continue;
    }
    names.add(relative.toLowerCase());
    const file = path.join(root, ...relative.split('/'));
    try {
      const info = lstatSync(file);
      const resolved = realpathSync(file);
      const within = path.relative(canonicalRoot, resolved);
      if (!info.isFile() || info.isSymbolicLink() || !within || path.isAbsolute(within)
        || within === '..' || within.startsWith(`..${path.sep}`)) throw new Error('不是包内普通文件');
      if (info.size !== item.bytes) throw new Error('字节数不符');
      if (await hashFile(file) !== item.sha256.toLowerCase()) throw new Error('SHA-256 不符');
      checked++;
    } catch (error) {
      failures.push(`${relative}：${error.code === 'ENOENT' ? '文件缺失' : error.message}`);
    }
  }
  return { checked, total: manifest.files.length, failures, nodeVersion: manifest.nodeVersion };
}

export function createTrialEnvironment({ mode, environment = process.env, root = packageRoot }) {
  if (!modes.has(mode)) throw new Error('不支持的试用启动模式。');
  const result = withBundledNodePath(environment, path.join(root, 'runtime'));
  const base = environment.ACAGEMM_TRIAL_HOME
    ? path.resolve(environment.ACAGEMM_TRIAL_HOME)
    : path.join(environment.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Acagemm', 'internal-trial-v1');
  const home = base;
  const port = environment.ACAGEMM_TRIAL_PORT || '4278';
  if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535) {
    throw new Error('ACAGEMM_TRIAL_PORT 必须是 1024 至 65535 的端口号。');
  }
  for (const key of ['LOCAL_C500_API_URL', 'OPERATOR_RUNTIME_CONNECTION_MODE',
    'OPERATOR_RUNTIME_EXPECTED_PID', 'OPERATOR_RUNTIME_EXPECTED_OWNER_PID',
    'OPERATOR_RUNTIME_EXPECTED_STARTED_AT', 'OPERATOR_EXISTING_RUNTIME_POLICY']) delete result[key];
  Object.assign(result, {
    LOCAL_C500_TESTER_HOME: home,
    LOCAL_C500_API_PORT: port,
    OPERATOR_STORAGE_ROOT: home,
    OPERATOR_DATA_DIR: path.join(home, 'data'),
    OPERATOR_RUNTIME_DIR: path.join(home, 'runtime'),
    OPERATOR_BRIDGE_DIR: path.join(home, 'runtime', 'agent-bridge'),
    OPERATOR_TEST_QUEUE_FILE: path.join(home, 'runtime', 'operator-test-queue.jsonl'),
    OPERATOR_LOCAL_C500_DIR: path.join(home, 'local-c500-tasks'),
    OPERATOR_RUNTIME_MODE: 'claude-code',
    OPERATOR_TEST_BACKEND: 'local-shared-gpu',
    OPERATOR_HARDWARE_DISABLED: mode === 'check' ? '1' : '0',
    OPERATOR_EXECUTION_BACKEND: 'generate-only',
    OPERATOR_LOCAL_CPU: '0',
    OPERATOR_SIMULATION: '0',
    OPERATOR_LOCAL_C500_SIMULATION: '0',
    OPERATOR_LOCAL_C500_MOCK: '0',
  });
  return { environment: result, home };
}

export async function main(args = process.argv.slice(2)) {
  const { mode, snapshot } = parseArguments(args);
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('此试用包仅支持 Windows x64。');
  const node = path.join(packageRoot, 'runtime', 'node.exe');
  const appRoot = path.join(packageRoot, 'app');
  const { environment, home } = createTrialEnvironment({ mode });
  if (mode === 'check') {
    const integrity = await verifyManifest();
    console.log(`包文件完整性：${integrity.checked}/${integrity.total} 项通过。`);
    if (integrity.failures.length) {
      for (const failure of integrity.failures.slice(0, 20)) console.error(`  ${failure}`);
      if (integrity.failures.length > 20) console.error(`另有 ${integrity.failures.length - 20} 项失败。`);
      return 1;
    }
    console.log(`内置 Node：${isFile(node) ? '入口存在' : '入口缺失'}；清单版本 ${integrity.nodeVersion || '未记录'}。`);
    console.log(`Git：${lookupExecutable('git.exe', environment) ? '入口存在' : '未找到；导入、正式 Mission 和生成需要外部 Git'}。`);
    for (const provider of ['claude', 'codex']) {
      const found = discoverAgent(provider, environment);
      console.log(`${provider}：${found.exists ? '入口存在' : '入口未找到'}${found.explicit ? '（使用显式 command）' : ''}。`);
    }
    console.log('只核对文件与入口；未检查登录、模型调用、余额、网络或硬件。');
    return isFile(node) ? 0 : 1;
  }
  const launcher = path.join(appRoot, 'tools', 'local-c500-tester', 'launcher.cjs');
  if (!isFile(node) || !isFile(launcher) || !isFile(path.join(appRoot, 'node_modules', 'ink', 'package.json'))) {
    throw new Error('试用包的运行时或生产依赖不完整。请重新解压；启动器不会下载或安装依赖。');
  }
  for (const provider of ['claude', 'codex']) {
    const found = discoverAgent(provider, environment);
    if (found.command) environment[provider === 'claude' ? 'CLAUDE_COMMAND' : 'CODEX_COMMAND'] = found.command;
    console.log(`${provider}：${found.exists ? '本机入口存在' : '本机入口未找到，可先浏览和编辑配置'}。`);
  }
  console.log('首次默认 Agent：Claude Code；TUI 已保存的设置优先。首页按 S 连接服务并选择模型，首次空白运行会自动应用。');
  console.log('统一启动入口：默认仅生成。按 S → Shift+E 选择本机 NVIDIA 执行后端和 CUDA Python；保存后重开同一入口生效。启动界面不会创建或启动新任务，设备测试仍需正式准入。');
  console.log(`数据目录：${home}`);
  mkdirSync(home, { recursive: true });
  const launcherArgs = [launcher, '--backend', environment.OPERATOR_TEST_BACKEND, ...(snapshot ? ['--snapshot'] : [])];
  const launched = spawnSync(node, launcherArgs, { cwd: appRoot, env: environment, stdio: 'inherit', shell: false });
  if (launched.error) throw new Error(`无法启动产品：${launched.error.message}`);
  return Number.isInteger(launched.status) ? launched.status : launched.signal === 'SIGINT' ? 130 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch (error) { console.error(`Acagemm：${error.message}`); process.exitCode = 1; }
}
