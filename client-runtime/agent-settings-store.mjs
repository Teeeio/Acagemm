import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { agentSettingsDisabledReason, agentSettingsFromEnvironment, applyAgentSettingsEnvironment, normalizeAgentSettings } from './agent-settings.mjs';
import { resolveAgentConnectionEnvironment } from './agent-connections-store.mjs';

const storageError = () => Object.assign(new Error('保存的 Agent 设置损坏，未覆盖原文件。'), {
  code: 'AGENT_SETTINGS_STORAGE_INVALID', status: 500,
});
const normalizeDocument = input => {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).length !== 3 || input.schemaVersion !== 1
    || !Object.hasOwn(input, 'revision') || !Object.hasOwn(input, 'settings')
    || !Number.isSafeInteger(input.revision) || input.revision < 0) throw storageError();
  try {
    return { schemaVersion: 1, revision: input.revision, settings: normalizeAgentSettings(input.settings) };
  } catch { throw storageError(); }
};

export const createAgentSettingsStore = ({ file } = {}) => {
  if (typeof file !== 'string' || !file) throw new TypeError('Agent settings storage requires a file.');
  const read = async () => {
    let bytes;
    try {
      const metadata = await stat(file);
      if (!metadata.isFile() || metadata.size > 16384) throw storageError();
      bytes = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    try { return normalizeDocument(JSON.parse(bytes)); }
    catch { throw storageError(); }
  };
  const write = async document => {
    const normalized = normalizeDocument(document);
    // Corrupt retained evidence must not disappear through a direct adapter call.
    await read();
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
      for (let attempt = 0; ; attempt += 1) {
        try { await rename(temporary, file); break; }
        catch (error) {
          if (!['EPERM', 'EACCES'].includes(error.code) || attempt >= 5) throw error;
          await delay(20 * (attempt + 1));
        }
      }
      return normalized;
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  };
  return { read, write };
};

export const resolveAgentSettingsLaunch = async ({ file, environment = process.env } = {}) => {
  if (agentSettingsDisabledReason(environment)) {
    return { environment, settings: agentSettingsFromEnvironment(environment), revision: 0 };
  }
  const document = await createAgentSettingsStore({ file }).read();
  if (!document) return { environment, settings: agentSettingsFromEnvironment(environment), revision: 0 };
  const configured = applyAgentSettingsEnvironment(environment, document.settings);
  const projected = document.settings.connectionId ? await resolveAgentConnectionEnvironment({
    file: path.join(path.dirname(file), 'agent-connections.json'), environment: configured,
    connectionId: document.settings.connectionId, model: document.settings.claudeModel,
  }) : configured;
  return { environment: projected, settings: document.settings, revision: document.revision };
};
