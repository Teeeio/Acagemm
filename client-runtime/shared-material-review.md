# Host-selected shared material review

`shared-material-review.mjs` is an I/O adapter for the existing Experience
Service `verifySharedMaterials` constructor port. It does not create a business
record, repository, service, queue, tool, or execution authority. Product backend
Runtime owns this port; Agent Runtime and request bodies cannot configure it.

## Public contract

`createSharedMaterialReview({artifactPath, artifactSha256, evidenceRoot,
readWorkspaceRoots, now = Date.now})` returns a synchronous
`({record, materials}) => boolean`. Both selection fields omitted returns
`undefined`, preserving fail-closed domain behavior. Partial or invalid host
configuration throws `EXPERIENCE_MATERIAL_REVIEW_INVALID`. The constructor checks
the currently selected artifact's format, bytes and path safety. Current time,
Workspace membership and snapshot contents are checked for every decision;
missing state during storage bootstrap is not a startup error. Any runtime
uncertainty returns `false`.

`sharingReviewRecordDigest(record)` is `contentDigest(canonicalJson(record))`
after deleting **only** top-level `createdAt` and `updatedAt`. ID, version,
Project, source, status, visibility and every other field remain bound. The
adapter requires a complete active shared record. The domain remains responsible
for normalization, recursive reference visibility and current-head ACL checks.
This adapter cannot replace them.

The host passes a canonical absolute artifact path inside a canonical absolute
`evidenceRoot` and selects its exact SHA-256 (bare lowercase hexadecimal or
`sha256:` form). `readWorkspaceRoots` must synchronously return **all** current
Agent Workspace roots or their reserved parent roots as dense absolute canonical
paths. Future directories are allowed only when every existing ancestor is safe.
The adapter cannot prove that a host omitted a Workspace from this port; the
composition root owns completeness. An empty list is valid only when there are
no relevant Workspace roots. A Promise, exception, invalid list, unsafe ancestor,
or intersection in either direction with the evidence root denies the decision.
`now()` returns finite milliseconds since the epoch.

## Independently reviewed attachment

The bounded UTF-8 JSON manifest has exactly these keys:

```text
{ schemaVersion: "operator-studio.shared-material-review/v1",
  reviewer, reviewedAt, expiresAt, packets }
packet: { record, recordDigest, materials }
material entry: { material, disclosure, sourceSnapshot, rightsSnapshot, reviewBasis }
snapshot: { path, bytes, sha256 }
```

Limits are 256 KiB per artifact, 64 packets, 128 material entries per packet,
and 8 MiB of positive-length bytes per snapshot. `reviewer` is 1–200 characters;
`reviewBasis` is 1–2000. Timestamps use ISO format. Expiry is after review and no
more than 30 days later. Review time may be no more than five seconds ahead of
the observed host clock; an expired or uncertain clock denies approval.
`recordDigest` and snapshot `sha256` use `sha256:` plus 64 lowercase hex digits.

The complete raw material object is preserved exactly, including presence/value
of `reference`, optional `version`, and optional `digest`. Domain-material and
review-material sets must match with no extra, missing or duplicated entry.
When present, the material SHA-256 must match the retained source bytes.
Disclosure is only `public-original` or `public-sanitized-excerpt`; private or
unknown originals cannot be approved by a matching digest, human review flag,
URL, Project allowlist, Mission result or another shared record. A sanitized
excerpt has its own exact reviewed bytes and retained disclosure-rights basis.

Every source and rights snapshot is an ordinary single-link file inside the
evidence root, separate from the manifest. All existing ancestors must be
canonical directories with no symbolic link or junction. The adapter checks
open-file identity, size, timestamps and path identity around bounded reads,
re-reads selected artifact bytes, and rechecks snapshot and Workspace identities
before returning. There is no approval cache, network fetch, execution or write.
The host must prevent Agents from changing the selected evidence or configuration.

The authority is the independent maintainer's informed selection of these exact
reviewed bytes in host configuration. A hash authenticates byte identity, not
redistribution rights. The maintainer must review whole text, all recursive
originals and retained public/right evidence before selection. A software test
attachment is not approval of real materials. Replacing or editing the artifact
without a matching new host selection revokes approval. Removing a snapshot or
its rights evidence also revokes it on the next decision.

Existing append-only history, frozen round contexts, record deactivation,
hardware evidence classes, publication restrictions, budgets and the common
serial test queue remain unchanged.
