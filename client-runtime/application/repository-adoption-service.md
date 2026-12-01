# Repository Adoption Service Contract

Adopts an eligible managed-runtime candidate into the Iteration Repository after a passed Accept Gate. Ineligible states are no-ops; adoption failures become explicit blocked recovery state and a runtime event. Inputs/outputs are `{ state }` and `{ changed, state }`.

The managed production path requires `candidate.adoptionBase.missionId` and `.sourceRunId` to match the active Mission and candidate generation run. It forwards that immutable base and `candidate.patchDigest` through `adoptPatch`. The adapter verifies exact source and Repository identities; this service neither edits Git nor computes a merge. Missing historical base metadata blocks with `ITERATION_REPOSITORY_BASE_REQUIRED` and requires explicit regeneration. Only confirmed repository adoption permits automatic policy adoption and knowledge maintenance; errors preserve blocked recovery and emit `repository.adoption_blocked`.
