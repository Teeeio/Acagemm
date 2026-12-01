const IMPORT_PATH = /^\/api\/projects\/([^/]+)\/experiences\/import-kernel-wiki$/;
const KNOWLEDGE_PATH = /^\/api\/projects\/([^/]+)\/experiences\/(import\/preview|import\/apply|annotations|probe)$/;
const COLLECTION_PATH = /^\/api\/projects\/([^/]+)\/experiences(?:\/([^/]+))?$/;
const KNOWLEDGE_METHODS = Object.freeze({ 'import/preview': 'previewImport', 'import/apply': 'applyImport', annotations: 'annotate', probe: 'probe' });

// __bridge is HTTP response decoration, not part of the domain preview. Preserve
// all other fields/descriptors so application/domain validation still rejects
// unknown business fields; no decorator value supplies access or evidence.
const withoutPreviewBridge = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(body))) return body;
  const descriptor = Object.getOwnPropertyDescriptor(body, 'preview');
  const preview = descriptor?.value;
  if (!preview || typeof preview !== 'object' || Array.isArray(preview)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(preview)) || !Object.hasOwn(preview, '__bridge')) return body;
  const fields = Object.getOwnPropertyDescriptors(preview);
  delete fields.__bridge;
  const cleaned = Object.create(Object.getPrototypeOf(preview), fields);
  return Object.create(Object.getPrototypeOf(body), {
    ...Object.getOwnPropertyDescriptors(body), preview: { ...descriptor, value: cleaned },
  });
};

export function createExperienceRoutes({ json, readJson, experiences } = {}) {
  if (typeof json !== 'function' || typeof readJson !== 'function' || !experiences) throw new TypeError('Experience routes require HTTP helpers and an application service.');
  return async ({ request, response, url }) => {
    // Reserved import/annotation/probe paths precede the generic experience id.
    const knowledge = KNOWLEDGE_PATH.exec(url.pathname);
    if (knowledge) {
      if (request.method !== 'POST') return false;
      const body = await readJson(request);
      const input = knowledge[2] === 'import/apply' ? withoutPreviewBridge(body) : body;
      const outcome = await experiences[KNOWLEDGE_METHODS[knowledge[2]]](decodeURIComponent(knowledge[1]), input);
      json(response, outcome.statusCode, outcome.payload);
      return true;
    }
    const imported = IMPORT_PATH.exec(url.pathname);
    if (imported) {
      if (request.method !== 'POST') return false;
      const outcome = await experiences.importKernelWiki(decodeURIComponent(imported[1]), await readJson(request));
      json(response, outcome.statusCode, outcome.payload);
      return true;
    }
    const match = COLLECTION_PATH.exec(url.pathname);
    if (!match) return false;
    const projectId = decodeURIComponent(match[1]);
    const id = match[2] ? decodeURIComponent(match[2]) : null;
    let outcome;
    if (request.method === 'GET') {
      const version = url.searchParams?.get('version');
      const filters = Object.fromEntries(['source', 'type', 'status', 'hardware'].filter((key) => url.searchParams?.has(key)).map((key) => [key, url.searchParams.get(key)]));
      outcome = id ? await experiences.get(projectId, id, version === null || version === undefined ? {} : { version: Number(version) })
        : await experiences.list(projectId, filters);
    } else if (request.method === 'POST' && !id) {
      outcome = await experiences.create(projectId, await readJson(request));
    } else if (request.method === 'PATCH' && id) {
      outcome = await experiences.update(projectId, id, await readJson(request));
    } else return false;
    json(response, outcome.statusCode, outcome.payload);
    return true;
  };
}
