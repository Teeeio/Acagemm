import { normalizeAgentConnectionRequest, normalizeAgentConnectionModels, agentConnectionCatalogFailure } from './agent-connections.mjs';

const failure = (code, status, message) => Object.assign(new Error(message), { code, status });
const invalidCatalog = () => failure('AGENT_PROVIDER_CATALOG_INVALID', 502, '服务商未返回有效模型目录，请检查服务地址与接口兼容性。');
const maxBytes = 256 * 1024;

export const createAgentProviderCatalog = ({ fetchImpl = fetch, timeoutMs = 10_000 } = {}) => {
  if (typeof fetchImpl !== 'function') throw new TypeError('Agent provider catalog requires fetch.');
  const deadlineMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 10_000) : 10_000;
  const discover = async input => {
    const connection = normalizeAgentConnectionRequest(input);
    const base = connection.baseUrl.replace(/\/+$/, '');
    const endpoint = connection.providerId === 'deepseek' ? 'https://api.deepseek.com/models'
      : `${base}${/\/v1$/i.test(base) ? '' : '/v1'}/models`;
    const headers = { Accept: 'application/json', ...(connection.providerId === 'deepseek'
      ? { Authorization: `Bearer ${connection.apiKey}` }
      : { 'x-api-key': connection.apiKey, 'anthropic-version': '2023-06-01' }) };
    const controller = new AbortController();
    let reader;
    const timeoutError = () => failure('AGENT_PROVIDER_CATALOG_TIMEOUT', 504, '读取服务商模型目录超时，请稍后重试。');
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        void reader?.cancel().catch(() => {});
        reject(timeoutError());
      }, deadlineMs);
    });
    const operation = async () => {
      const response = await fetchImpl(endpoint, { method: 'GET', headers, redirect: 'error', signal: controller.signal });
      if (response.status === 401 || response.status === 403) {
        throw failure('AGENT_PROVIDER_AUTH_FAILED', 502, '服务商认证失败，请检查 API Key。');
      }
      if (!response.ok || response.redirected) throw failure('AGENT_PROVIDER_CATALOG_FAILED', 502, '无法读取服务商模型目录，请检查服务地址与网络。');
      const length = Number(response.headers?.get('content-length'));
      if (length > maxBytes) throw failure('AGENT_PROVIDER_CATALOG_TOO_LARGE', 502, '服务商模型目录超过读取上限，请使用较小的兼容目录。');
      if (!response.body?.getReader) throw invalidCatalog();
      reader = response.body.getReader();
      const chunks = [];
      let bytes = 0;
      while (true) {
        const part = await reader.read();
        if (part.done) break;
        if (!(part.value instanceof Uint8Array)) throw invalidCatalog();
        bytes += part.value.byteLength;
        if (bytes > maxBytes) throw failure('AGENT_PROVIDER_CATALOG_TOO_LARGE', 502, '服务商模型目录超过读取上限，请使用较小的兼容目录。');
        chunks.push(part.value);
      }
      const buffer = new Uint8Array(bytes);
      let offset = 0;
      for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.byteLength; }
      let document;
      try { document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)); }
      catch { throw invalidCatalog(); }
      if (!document || typeof document !== 'object' || Array.isArray(document) || !Array.isArray(document.data)
        || !document.data.length || document.data.length > 200) throw invalidCatalog();
      let models;
      try {
        models = normalizeAgentConnectionModels(document.data.map(item => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalidCatalog();
          return { id: item.id, name: connection.providerId === 'deepseek'
            ? item.name ?? item.display_name ?? item.id : item.display_name ?? item.name ?? item.id };
        }));
      } catch { throw invalidCatalog(); }
      if (models.some(model => model.id.includes(connection.apiKey) || model.name.includes(connection.apiKey))) throw invalidCatalog();
      return models;
    };
    try { return await Promise.race([operation(), timeout]); }
    catch (error) {
      throw agentConnectionCatalogFailure(error);
    } finally {
      clearTimeout(timer);
      controller.abort();
      void reader?.cancel().catch(() => {});
    }
  };
  return { discover };
};
