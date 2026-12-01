import { appendExperience, appendManualExperienceAnnotation, appendVerifiedExperienceAnnotation, experienceError, readExperiences, retrieveExperienceContext, retrieveExperienceSelection, updateExperience } from '../experience-contract.mjs';
import { applyKernelWikiSnapshot, applyKnowledgeImport, previewKnowledgeImport, isKnowledgeImportOwnershipReference } from '../kernel-wiki-import.mjs';

// Ordinary CRUD cannot stamp selection provenance or take over an import owner.
const ordinaryInput = (value, api) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (Object.hasOwn(value, 'selectionMetadata')) throw experienceError('EXPERIENCE_INVALID', `selectionMetadata is not writable through ${api}; it is only accepted by the explicit KernelWiki import API.`, 400);
    if (Array.isArray(value.evidenceRefs) && value.evidenceRefs.some(isKnowledgeImportOwnershipReference)) throw experienceError('EXPERIENCE_INVALID', 'Import ownership references are not writable through ordinary CRUD.', 400);
  }
  return value;
};

export function createExperienceService({ repository, now, createId, verifySharedMaterials } = {}) {
  if (!repository || typeof repository.read !== 'function' || typeof repository.transact !== 'function') throw new TypeError('repository.read and repository.transact are required');
  if (typeof now !== 'function') throw new TypeError('now must be an injected ISO timestamp function');
  if (typeof createId !== 'function') throw new TypeError('createId must be an injected identifier function');
  if (verifySharedMaterials !== undefined && typeof verifySharedMaterials !== 'function') throw new TypeError('verifySharedMaterials must be an injected function');
  const trustedOptions = (options = {}) => ({ allowedProjectIds: options?.allowedProjectIds ?? [], verifySharedMaterials });
  const retrieveWithSelection = async (query) => retrieveExperienceSelection(await repository.read(), query, { now: now() });
  return Object.freeze({
    read: async (id = null, options) => readExperiences(await repository.read(), id, options),
    create: async (input, options = {}) => {
      ordinaryInput(input, 'create');
      return repository.transact((draft) => appendExperience(draft, input, { id: createId(), now: now(), source: 'human', ...trustedOptions(options) }));
    },
    update: async (id, patch, options) => {
      ordinaryInput(patch, 'update');
      return repository.transact((draft) => {
        const head = draft.records.findLast((record) => record.id === id && record.projectId === options?.projectId);
        const retained = head?.evidenceRefs.filter(isKnowledgeImportOwnershipReference) ?? [];
        const next = patch && Array.isArray(patch.evidenceRefs) && retained.length
          ? { ...patch, evidenceRefs: [...patch.evidenceRefs, ...retained] } : patch;
        return updateExperience(draft, id, next, { projectId: options?.projectId, expectedVersion: options?.expectedVersion, ...trustedOptions(options) }, { now: now() });
      });
    },
    recordObservation: async (input) => repository.transact((draft) => appendExperience(draft, input, { id: createId(), now: now(), source: 'execution', ...trustedOptions() })),
    // Join the same writer lane; absence before a pending append is not authoritative.
    inspectObservation: async (input) => repository.transact((store) => {
      const { result } = appendExperience(structuredClone(store), input, { id: createId(), now: now(), source: 'execution', ...trustedOptions() });
      return { changed: false, result: result.created ? { status: 'absent' } : { status: 'recorded', experience: result.experience } };
    }),
    // Internal application ports only. No ordinary route is registered for these methods.
    recordVerifiedAnnotation: async (input, options={}) => repository.transact(draft=>appendVerifiedExperienceAnnotation(draft,input,
      {id:createId(),now:now(),...trustedOptions(options)})),
    inspectVerifiedAnnotation: async (input, options={}) => repository.transact(store=>{
      const {result}=appendVerifiedExperienceAnnotation(structuredClone(store),input,{id:createId(),now:now(),...trustedOptions(options)});
      return {changed:false,result:result.created?{status:'absent'}:{status:'recorded',experience:result.experience}};
    }),
    retrieve: async (query) => retrieveExperienceContext(await repository.read(), query, { now: now() }),
    retrieveWithSelection,
    probe: retrieveWithSelection,
    importKernelWiki: async (snapshot, { projectId, author } = {}) => repository.transact(
      (draft) => applyKernelWikiSnapshot(draft, snapshot, { projectId, now: now(), author }),
    ),
    previewImport: async (material, options = {}) => previewKnowledgeImport(await repository.read(), material, { ...options, ...trustedOptions(options), now: now() }),
    applyImport: async (material, preview, options = {}) => repository.transact(
      (draft) => applyKnowledgeImport(draft, material, preview, { ...options, ...trustedOptions(options), now: now() }),
    ),
    annotateManual: async (input, options = {}) => repository.transact(
      (draft) => appendManualExperienceAnnotation(draft, input, { ...trustedOptions(options), id: createId(), now: now() }),
    ),
  });
}
