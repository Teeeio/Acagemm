import { mkdir, lstat, readFile, open, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { normalizeExecutionSettings, executionSettingsFromEnvironment, executionSettingsDisabledReason, applyExecutionSettingsEnvironment } from './execution-settings.mjs';
import { resolvePythonExecutable } from './platform-runtime.mjs';

const storageError = () => Object.assign(new Error('保存的执行设置损坏，未覆盖原文件。'), { code: 'EXECUTION_SETTINGS_STORAGE_INVALID', status: 500 });
const normalizeDocument = input => {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Reflect.ownKeys(input).length !== 3
    || input.schemaVersion !== 1 || !Object.hasOwn(input, 'revision') || !Object.hasOwn(input, 'settings')
    || !Number.isSafeInteger(input.revision) || input.revision < 0) throw storageError();
  try { return { schemaVersion: 1, revision: input.revision, settings: normalizeExecutionSettings(input.settings) }; }
  catch { throw storageError(); }
};

export const createExecutionSettingsStore = ({ file } = {}) => {
  if (typeof file !== 'string' || !file) throw new TypeError('Execution settings storage requires a file.');
  const read = async () => {
    let text;
    try {
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 16384) throw storageError();
      text = await readFile(file, 'utf8');
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    try { return normalizeDocument(JSON.parse(text)); } catch { throw storageError(); }
  };
  const write = async document => {
    const normalized = normalizeDocument(document);
    await read();
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      const handle = await open(temporary, 'wx');
      try { await handle.writeFile(`${JSON.stringify(normalized, null, 2)}\n`, 'utf8'); await handle.sync(); }
      finally { await handle.close(); }
      for (let attempt = 0; ; attempt++) {
        try { await rename(temporary, file); break; }
        catch (error) {
          if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 5) throw error;
          await delay(20 * (attempt + 1));
        }
      }
      return normalized;
    } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  };
  return { read, write };
};

export const resolveExecutionSettingsLaunch = async ({ file, environment = process.env, rootDir } = {}) => {
  if (executionSettingsDisabledReason(environment)) return { environment, settings: executionSettingsFromEnvironment(environment), revision: 0, configurationDigest: null };
  const document = await createExecutionSettingsStore({ file }).read();
  if (!document) return { environment, settings: executionSettingsFromEnvironment(environment), revision: 0, configurationDigest: null };
  const configured = applyExecutionSettingsEnvironment(environment, document.settings);
  const payload = { backendId: document.settings.backendId, pythonExecutable: resolvePythonExecutable({ rootDir, env: configured }),
    hardwareDisabled: environment.OPERATOR_HARDWARE_DISABLED === '1' };
  const configurationDigest = `sha256:${createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
  configured.OPERATOR_EXECUTION_CONFIG_DIGEST = configurationDigest;
  return { environment: configured, settings: document.settings, revision: document.revision, configurationDigest };
};
