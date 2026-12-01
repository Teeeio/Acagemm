import { mkdir, readFile, rename, lstat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { agentSettingsDisabledReason } from './agent-settings.mjs';
import { normalizeAgentConnectionId, normalizeAgentConnectionModel, normalizeAgentConnectionsDocument } from './agent-connections.mjs';

const storageError = () => Object.assign(new Error('服务商凭据文件不可用或已损坏，未覆盖原文件。'), {
  code: 'AGENT_CONNECTION_STORAGE_INVALID', status: 500,
});
const launchError = () => Object.assign(new Error('选定的服务商连接或模型不可用，请在设置中重新选择。'), {
  code: 'AGENT_CONNECTION_SELECTION_INVALID', status: 400,
});
const normalizeDocument = input => {
  try { return normalizeAgentConnectionsDocument(input); } catch { throw storageError(); }
};

export const createAgentConnectionsStore = ({ file } = {}) => {
  if (typeof file !== 'string' || !file) throw new TypeError('Agent connection storage requires a file.');
  const read = async () => {
    let bytes;
    try {
      const metadata = await lstat(file);
      if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 8 * 1024 * 1024) throw storageError();
      bytes = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw storageError();
    }
    try { return normalizeDocument(JSON.parse(bytes)); } catch { throw storageError(); }
  };
  const write = async document => {
    const normalized = normalizeDocument(document);
    await read();
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(temporary, `${JSON.stringify(normalized, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      for (let attempt = 0; ; attempt += 1) {
        try { await rename(temporary, file); break; }
        catch (error) {
          if (!['EPERM', 'EACCES'].includes(error.code) || attempt >= 5) throw error;
          await delay(20 * (attempt + 1));
        }
      }
      return normalized;
    } catch { throw storageError(); }
    finally { await unlink(temporary).catch(() => {}); }
  };
  return { read, write };
};

// This returns a child-process environment, never a transport DTO or credentials
// record. Call only during ordinary launch before importing Provider clients.
export const resolveAgentConnectionEnvironment = async ({ file, environment = process.env, connectionId, model } = {}) => {
  if (!connectionId || agentSettingsDisabledReason(environment)) return environment;
  try { normalizeAgentConnectionId(connectionId); normalizeAgentConnectionModel({ id: model, name: model }); }
  catch { throw launchError(); }
  const document = await createAgentConnectionsStore({ file }).read();
  const connection = document?.connections.find(item => item.id === connectionId);
  if (!connection || !connection.models.some(item => item.id === model)) throw launchError();
  return { ...environment, OPERATOR_RUNTIME_MODE: 'claude-code', OPERATOR_AGENT_CONNECTION_ID: connection.id,
    ANTHROPIC_BASE_URL: connection.baseUrl, ANTHROPIC_MODEL: model,
    ANTHROPIC_AUTH_TOKEN: connection.providerId === 'deepseek' ? connection.apiKey : '',
    ANTHROPIC_API_KEY: connection.providerId === 'deepseek' ? '' : connection.apiKey,
    CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    CLAUDE_CODE_USE_BEDROCK: '0', CLAUDE_CODE_USE_VERTEX: '0', CLAUDE_CODE_USE_FOUNDRY: '0' };
};
