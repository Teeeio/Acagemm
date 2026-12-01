# Workspace Manager Contract

`readImportedSource({project,paths})` reads only regular blobs at the registered
`sourceImport.importedHead`; application derives paths from frozen declarations.
It uses the importer's isolated Git environment with hooks, lazy fetching,
maintenance and optional locks disabled. Links, unsafe paths, non-UTF-8 and
closures outside the existing 32-file/1-MiB capture bound fail closed. Empty
dependency files are preserved; the domain requires nonempty bridge and oracle.
The receipt returns exact base64 bytes/descriptors and unchanged Project/import
identity. This port does not initialize a Workspace, change HEAD, run source,
fetch from the network, import results or allocate a clock. Existing
`captureCandidateSource` separately checks mutable Workspace equality.

Managed Snapshot initialization preserves current raw source bytes and ordinary
Git file modes. For tracked files on Windows or a source with core.filemode=false,
the source index supplies mode (including staged chmod); POSIX filemode-aware
sources retain the actual working-tree executable bit. Contents always come from
the working tree, so staged/unstaged content is not replaced by an index blob.
Tracked ignored files remain tracked; ordinary untracked files retain the existing
ignore behavior. Non-Git templates remain supported. Links, special files,
conflicted index stages and nonordinary Git entries reject before baseline commit.
The new target uses isolated Git, disabled content conversion and raw blob/index
plumbing; POSIX chmod affects only newly copied target files. Source index drift
or copied-byte drift rejects. No existing Mission snapshot is migrated or repaired.
Exact Repository/Workspace tree and candidate mode guards remain unchanged.



`snapshotGit(args,cwd,input?)` exposes the existing isolated import Git port to

the explicit-attempt workspace adapter. It retains scoped environment/config,

disabled hooks/fsmonitor/lazy-fetch, bounded output and the 20-second timeout.

Callers use raw-object plumbing rather than repository programs/content filters.



`captureDiff(target,{readOnly:true})` skips intent-to-add and reports untracked

non-generated files plus HEAD. Frozen feedback rejects untracked additions and

compares the captured patch and immutable source manifest without index writes.

Default capture behavior remains unchanged for candidate generation.



`workspace-manager.mjs` is the filesystem/Git adapter. Application services consume

its injected public port; it does not register Projects, decide Gates, run Agents,

execute repository scripts or own a second iteration workflow.



Existing APIs remain `ensure`, `inspect`, `bootstrapRepository`, `captureDiff`,

`inspectSources`, `updateSourceRegistry`, `adoptPatch`, `applyWorkspacePatch`,

`revertAdoption`, `excludeProjectRuntime` and `git`. Existing fixture/workspace

behavior and remote bootstrap are unchanged by local source import.



## Controlled local source import



`importSourceRepository({ sourceRepository, root, registeredRoots = [] })` imports

an ordinary local Git working tree into an independent managed baseline. Both

paths must be absolute. `root` must be absent or an empty directory; its parent

must already exist. Source/destination and destination/registered-project roots

must not overlap, including after canonical resolution. No existing Project is

automatically reused, migrated or updated.



The result contains:



- `root`, `repository = root/repository`, `sourceRoot = root/sources`, and

  `runtimeRoot = root/.operator-studio`.

- `sourceImport`: schemaVersion `1`, mode `working-tree-snapshot`, original

  `repository` input, `canonicalRepository`, full source `head` (null for an

  unborn repository), `indexDigest`, `snapshotDigest`, `dirty`, `fileCount`,

  `totalBytes`, independent baseline `importedHead`, and `importedAt`.

- `rollback()`: an in-process compensating port for failed Project registration.

  It removes only this import's owned three-layer directories, after checking

  directory identity and link boundaries. A pre-existing empty root is retained;

  a newly created root is removed only if empty. Foreign entries are not removed.

  Call only while completing this import transaction, never as project deletion.



The adapter creates only a single-commit independent repository, not a clone or

linked worktree. It includes current bytes of indexed regular files and

non-ignored untracked files. Working-tree and staged deletions remain absent;

tracked ignored files remain included. Untracked ignored files, original `.git`,

history, remote settings, hooks, filters and credentials are not copied.

`sources` and the runtime root start empty; the application invokes the existing

layout port to create the descriptor and source registry.



`snapshotDigest` binds the source HEAD, raw index digest, ordered paths, Git file

modes and content hashes. Three reads (before copying, while copying, and after

baseline construction) must agree. Each file is also checked before and after

its bounded handle read. Drift fails closed without retry or registration.

This is optimistic snapshot validation, not an OS lock against hostile concurrent

filesystem mutation. `dirty` compares raw working-tree/index objects with HEAD;

it deliberately does not run Git status or clean filters, so line-ending/filter

normalization can also make it true for a Git-normalized clean worktree.



Import uses isolated Git environment/config overrides, read-only source plumbing,

and hash-object `--no-filters` / update-index / commit-tree for the destination.

Optional index locks, fsmonitor, global config, hooks and lazy fetch are disabled.

Destination info/attributes disables content conversion so its baseline contains

the exact copied bytes. No network or source repository programs are run.



Admission defaults: at most **20,000 listed paths**, **512 MiB total file bytes**,

**64 MiB per file**, **16 MiB Git command output/index**, and **20 seconds per Git

command**. `createWorkspaceManager({sourceImportLimits})` may tighten the first

three limits for a host/test; HTTP callers cannot raise them. Paths are portable

and case-unambiguous. Links/junctions (even internal links), special files,

embedded repositories, submodules, unresolved index conflicts, linked worktrees,

external/shared object stores and partial clones are refused. Reserved `.git`

and `.operator-studio` path components cannot be imported as ordinary content.



## Stable errors



| Code | Status | Meaning |

|---|---:|---|

| `PROJECT_SOURCE_NOT_ABSOLUTE` / `PROJECT_ROOT_NOT_ABSOLUTE` | 400 | Invalid absolute input path |

| `PROJECT_SOURCE_NOT_GIT` | 400 | Not an ordinary Git root |

| `PROJECT_IMPORT_PARENT_UNAVAILABLE` | 400 | Destination parent is unavailable |

| `PROJECT_IMPORT_PATH_OVERLAP` | 409 | Source and destination overlap |

| `PROJECT_IMPORT_PROJECT_EXISTS` | 409 | Destination overlaps a registered Project |

| `PROJECT_IMPORT_TARGET_NOT_EMPTY` | 409 | Occupied destination or competing import |

| `PROJECT_IMPORT_LINK_UNSUPPORTED` | 400 | Link/junction in selected source or destination |

| `PROJECT_IMPORT_ENTRY_UNSUPPORTED` | 400 | Nonregular source entry / embedded repository |

| `PROJECT_IMPORT_PATH_INVALID` | 400 | Unsafe/reserved/ambiguous path, including embedded directory entries |

| `PROJECT_IMPORT_SUBMODULE_UNSUPPORTED` | 400 | Gitlink/submodule cannot be safely snapshotted |

| `PROJECT_IMPORT_GIT_LAYOUT_UNSUPPORTED` | 400 | External/shared objects or partial clone |

| `PROJECT_IMPORT_UNMERGED` | 409 | Unresolved index merge |

| `PROJECT_IMPORT_LIMIT_EXCEEDED` | 413 | File, byte or metadata limit |

| `PROJECT_IMPORT_SOURCE_CHANGED` | 409 | Source changed across snapshot reads |

| `PROJECT_IMPORT_CLEANUP_BLOCKED` | 409 | Owned directory identity changed; automatic cleanup stopped |

| `PROJECT_IMPORT_FAILED` | 503 | Other bounded Git/filesystem failure |



## Verification



`node tests/project-source-import-test.mjs` uses real temporary Git repositories

and records per-case duration. `node tests/workspace-manager-test.mjs` verifies

existing Workspace behavior. Neither requires a model, GPU or remote service.



Git 子进程的 stdin/stdout/stderr 管道错误会拒绝当前操作，不能以退出码 0 掩盖可能丢失的输出，也不能让未处理的流错误终止整个本地 API。独立工作区初始化仍将错误投影为 WORKSPACE_GIT_INIT_FAILED；不会修改系统长路径策略或全局 Git 配置。Windows 的过长 cwd 仍可能不受子进程支持，客户端生成的项目组件保持短名；用户选定根路径过长时应显示具体操作失败。



## Exact cumulative candidate adoption



`captureAdoptionBase({workspace,repository})` freezes full Repository HEAD/tree, Workspace HEAD/tree and the stable cumulative Diff digest/tree before generation. Both paths must be absolute; Repository must be clean and equal either the Workspace baseline or stable candidate tree. Foreign divergence blocks generation.



`adoptPatch({repository,patchPath,candidateId,adoptionBase,expectedPatchDigest})` reconstructs the cumulative patch in a private Workspace index. It verifies patch digest, unchanged Workspace HEAD/Diff, every tracked raw source byte and ordinary-file mode, clean Repository and frozen HEAD. It transfers content-addressed Git objects locally, calculates the exact Repository-to-candidate delta, applies it with `--index`, verifies the resulting tree and updates HEAD by compare-and-swap. Workspace HEAD/files/real index stay unchanged. No network, three-way merge, fuzzy retry, reset or force fallback is used. A replay is idempotent only for the exact candidate tree, original parent and adoption subject.



The private adapter is `workspace-candidate-adoption.mjs`, composed only by Workspace Manager. Temporary private indices live beside the Mission Workspace and only their uniquely owned directories are removed. Git objects persist. A late concurrent edit or interrupted effect stays visible for explicit recovery; it is never reset automatically. `ITERATION_REPOSITORY_BASE_REQUIRED`, `BASELINE_DIVERGED`, `CANDIDATE_CHANGED`, `DIRTY`, `SOURCE_UNSUPPORTED` and `ADOPTION_INCOMPLETE` (all with the `ITERATION_REPOSITORY_` prefix) distinguish refused or incomplete effects. The historical unbound `adoptPatch` API remains for compatibility; production managed adoption always supplies the frozen binding.





`captureCandidateSource({workspace,requiredFiles=[]})` reuses the existing candidate-tool capture boundary: current complete Diff plus required files, at most 32 portable ordinary Workspace paths and 1 MiB total UTF-8. It resolves the physical boundary, verifies source encoding, and recaptures the Diff/root after reading. It returns `{manifest,sourceFiles}` with exact source text and the original manifest. It invokes no candidate code and provides the single Workspace port for MCP admission and generation-parent observations; missing or drifting inputs fail closed with the existing `AGENT_TOOL_SOURCE_*` errors.



## Cumulative reference Diff replacement



`replaceWorkspaceDiff({repository,currentDiff,targetDiff})` replaces an existing Mission Workspace's cumulative Diff without changing HEAD or committing/adopting it. `currentDiff` must be a fresh `captureDiff(...,{readOnly:true})` result; target Diff comes from a validated immutable candidate bundle. It rejects drift, unknown untracked files, out-of-root/reserved paths, links/shared files, invalid patch hashes and oversized patches. The adapter reverses the exact prior binary Diff, clears only index state with `reset --mixed HEAD`, requires the same clean HEAD, applies the exact target binary Diff, and checks its full Diff and file list. It uses bounded isolated Git calls, no hard reset, clean, fuzzy merge or backend code path. Equal Diffs return `changed:false`.



The caller must hold a protection checkpoint and restore it on any rejection after effects. The adapter does not manufacture a source receipt: application must invoke `pendingCandidateStore.verifyWorkspace` afterward to compare the complete frozen source/dependency bytes. Content conversion or a changed base may therefore be refused rather than normalized silently. Real temporary-Git and immutable-store regressions remain in `tests/workspace-manager-test.mjs`.

`captureCandidateSource` additionally accepts `readOnly=false`. Explicit true
propagates to both Diff observations and inspection. These observations reuse
the existing read-only Git plumbing with optional locks and diff.autoRefreshIndex disabled, without
intent-to-add, Git index/stat-cache refresh or scoped trust-file writes.
Read-only Diff also passes --no-textconv, so local diff converters do not run. They
never initialize/ensure/recover a Workspace. Read-only dirty follows the actual binary Diff, so a stale stat-only index
entry cannot turn restored identical bytes into a new patch. Default capture/Git
behavior is unchanged. The nearest Workspace and automatic-best tests compare real index,
project descriptor and trust-file bytes/timestamps across read-only observation.

Read-only changedFiles comes from NUL-delimited content numstat rather than
name-only stat hints. Binary and zero-line entries are retained; rename/copy
records preserve the original API's destination-path behavior. Restoring an
unchanged dependency cannot add it to a frozen candidate's changed-file set.
Malformed output fails closed. The original pending-store source/patch/file-set
checks and ordinary capture path remain unchanged. Workspace and pending-feedback
regressions cover the restored-dependency case with actual Git and frozen receipts.
