# Reference preparation HTTP contract

`createReferencePreparationRoutes({json,readJson,referencePreparation})` returns a
thin HTTP handler. Both mutations run under the existing State Repository writer.

- `POST /api/missions/:id/reference/prepare` forwards exactly
  `{requestId,expectedSemanticDigest,expectedSnapshotVersion,expectedTestSpecDigest}`.
  Returns 202 with `{state,materializer,runId}`.
- `POST /api/missions/:id/reference/confirm` forwards exactly
  `{expectedRunId,expectedRunPyDigest,expectedSemanticDigest,expectedSnapshotVersion}`.
  Returns 200 with `{state,baseline,semanticSnapshot}`.
- `POST /api/missions/:id/reference/revalidate` forwards exactly
  `{expectedRunId,expectedSemanticDigest,expectedSnapshotVersion,expectedTestSpecDigest}`.
  Returns 200 `{state,materializer,runId,revalidated:true}` for committed artifact
  outcomes; callers must read `materializer.status/error`. Guard refusals remain
  non-200. No Provider execution, confirmation or run start is implied.

Repeated requests retain their application receipt and include `idempotent:true`.
Version conflicts return 409. All admission, frozen identity, resource release,
journal and confirmation rules belong to the application service. The route does
not start candidate generation, change clocks or create measurement evidence.
