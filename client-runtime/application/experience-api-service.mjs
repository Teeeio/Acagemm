import { experienceError } from '../experience-contract.mjs';

const invalid = (message) => { throw experienceError('EXPERIENCE_INVALID', message, 400); };
const object = (value, allowed, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid(label + ' must be a plain object.');
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key) || !descriptor.enumerable || !('value' in descriptor)
      || (allowed && !allowed.includes(key))) invalid(label + ' contains an unsupported field.');
  }
  return value;
};
const safeId = (value, label) => {
  if (typeof value !== 'string' || value.length > 160 || !/^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/u.test(value) || value.includes('..')) invalid(label + ' must be a bounded safe identifier.');
  return value;
};
const reservedBodyFields = ['projectId', 'allowedProjectIds', 'evidence', 'verification', 'source', 'kind', 'selectionMetadata', 'verified', 'effect', 'verifySharedMaterials'];
const bodyObject = (body, { annotation = false } = {}) => {
  object(body, null, 'Experience body');
  for (const key of reservedBodyFields) if (Object.hasOwn(body, key)) invalid(key + ' is not a writable API field.');
  if (Object.hasOwn(body, 'feedback') && !annotation) invalid('feedback is only writable through the manual annotation API.');
  if (annotation && (!body.feedback || body.feedback.type !== 'manual')) invalid('Only manual feedback is writable through this API.');
  return body;
};
const exactBody = (body, keys, required) => {
  object(body, keys, 'Request body');
  for (const key of required) if (!Object.hasOwn(body, key)) invalid(key + ' is required.');
  return body;
};
const port = (experiences, name) => {
  if (typeof experiences[name] !== 'function') throw new TypeError('The injected Experience service does not provide ' + name + '.');
  return experiences[name];
};
export function createExperienceApiService({ loadState, experiences, resolveAccess, resolveProbeQuery } = {}) {
  if (typeof loadState !== 'function' || ['read', 'create', 'update'].some((name) => typeof experiences?.[name] !== 'function')) throw new TypeError('Experience API requires read-only state and experience service ports.');
  if (resolveAccess !== undefined && typeof resolveAccess !== 'function') throw new TypeError('resolveAccess must be an injected function.');
  if (resolveProbeQuery !== undefined && typeof resolveProbeQuery !== 'function') throw new TypeError('resolveProbeQuery must be an injected function.');
  const project = async (projectId) => {
    const state = await loadState();
    const item = typeof projectId === 'string' && state.projects?.find((entry) => entry.id === projectId);
    if (!item) throw experienceError('EXPERIENCE_PROJECT_NOT_FOUND', 'Project does not exist in this local Runtime.', 404);
    let allowedProjectIds = [projectId];
    if (resolveAccess) {
      const resolved = await resolveAccess({ state, project: item });
      object(resolved, ['allowedProjectIds'], 'Resolved access');
      if (!Array.isArray(resolved.allowedProjectIds) || resolved.allowedProjectIds.length > 100) invalid('Resolved access must contain a bounded project allowlist.');
      const catalog = new Set(state.projects.map((entry) => entry.id));
      for (const id of resolved.allowedProjectIds) if (!catalog.has(safeId(id, 'Allowed project'))) invalid('Resolved access contains an unknown project.');
      allowedProjectIds = [...new Set(resolved.allowedProjectIds)];
      if (allowedProjectIds.length > 100) invalid('Resolved access exceeds the project limit.');
    }
    return { projectId, allowedProjectIds };
  };
  return Object.freeze({
    async list(projectId, filters = {}) {
      object(filters, ['source', 'type', 'status', 'hardware'], 'List filters');
      for (const [key, value] of Object.entries(filters)) safeId(value, 'Filter ' + key);
      const payload = await experiences.read(null, await project(projectId));
      if (Object.keys(filters).length) payload.experiences = payload.experiences.filter((entry) => {
        const metadata = entry.knowledgeMetadata;
        return (!filters.source || [entry.source, metadata?.provenance.sourceType, entry.selectionMetadata?.source].includes(filters.source))
          && (!filters.type || [entry.kind, metadata?.type].includes(filters.type))
          && (!filters.status || entry.status === filters.status)
          && (!filters.hardware || (metadata?.applicability.hardware ?? entry.scope.hardware ?? []).includes(filters.hardware));
      });
      return { statusCode: 200, payload };
    },
    async get(projectId, id, { version } = {}) {
      return { statusCode: 200, payload: await experiences.read(id, { ...await project(projectId), ...(version !== undefined ? { version } : {}) }) };
    },
    async create(projectId, body) {
      const access = await project(projectId);
      return { statusCode: 201, payload: await experiences.create({ ...bodyObject(body), projectId }, access) };
    },
    async update(projectId, id, body) {
      const access = await project(projectId);
      const { expectedVersion, ...patch } = bodyObject(body);
      return { statusCode: 200, payload: await experiences.update(id, patch, { ...access, expectedVersion }) };
    },
    async importKernelWiki(projectId, body) {
      port(experiences, 'importKernelWiki');
      const access = await project(projectId);
      const { snapshot, author } = exactBody(body, ['snapshot', 'author'], ['snapshot']);
      return { statusCode: 200, payload: await experiences.importKernelWiki(snapshot, { projectId: access.projectId, author }) };
    },
    async previewImport(projectId, body) {
      port(experiences, 'previewImport');
      const access = await project(projectId);
      const { material, author } = exactBody(body, ['material', 'author'], ['material', 'author']);
      return { statusCode: 200, payload: await experiences.previewImport(material, { ...access, author }) };
    },
    async applyImport(projectId, body) {
      port(experiences, 'applyImport');
      const access = await project(projectId);
      const { material, preview, author } = exactBody(body, ['material', 'preview', 'author'], ['material', 'preview', 'author']);
      return { statusCode: 200, payload: await experiences.applyImport(material, preview, { ...access, author }) };
    },
    async annotate(projectId, body) {
      port(experiences, 'annotateManual');
      const access = await project(projectId);
      return { statusCode: 200, payload: await experiences.annotateManual({ ...bodyObject(body, { annotation: true }), projectId }, access) };
    },
    async probe(projectId, body) {
      port(experiences, 'retrieveWithSelection');
      const access = await project(projectId);
      const { query } = exactBody(body, ['query'], ['query']);
      object(query, null, 'Probe query');
      for (const key of reservedBodyFields) if (Object.hasOwn(query, key)) invalid(key + ' is not a writable probe field.');
      const missionId = safeId(query.missionId ?? 'knowledge-probe', 'Probe mission label');
      const roundId = safeId(query.roundId ?? 'probe', 'Probe round label');
      const prepared = resolveProbeQuery ? await resolveProbeQuery({ projectId, query: { ...query, missionId, roundId } }) : query;
      object(prepared, null, 'Resolved probe query');
      if ((prepared.projectId !== undefined && prepared.projectId !== projectId)
        || (prepared.missionId !== undefined && prepared.missionId !== missionId)
        || (prepared.roundId !== undefined && prepared.roundId !== roundId)) invalid('Resolved probe query changed its request identity.');
      return { statusCode: 200, payload: await experiences.retrieveWithSelection({ ...prepared, ...access, missionId, roundId }) };
    },
  });
}
