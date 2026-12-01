# Agent Runtime Module Contract

Main iterations preserve one same-Mission conversation across released runs.
Session selection is owned by `../agent-session.mjs`; provider clients validate
the original run and actual response identity. Every resume still creates a new
run with current permissions and context. An unavailable resume pauses the Mission.
The first turn uses the complete prompt; resumed turns append current deltas.
Every turn restates Workspace/tool controls and the original execution clock.

Agent-directed runs use `evidence-files.mjs` to write the original generation
snapshot as separate public feedback, pending, history, task/contract, reference
and guidance files under `bridgeDir/public-evidence/<originalRunId>`. `index.md`
is written last and records member bytes/digests. The 32 KiB planning catalog and
prompt carry its compact identity, not history bodies. No worker request,
provider environment or live reader is accepted. The provider gets that evidence
directory read-only and the active Workspace writable. File preparation failure
uses pre-Provider planning-context settlement. Metadata-only recovery verifies
the old index and every member before reusing the original cutoff, catalog,
source and clock; it never rebuilds evidence from new state. Public helper ports:
`writeGenerationEvidence(inputs)` and
`verifyGenerationEvidence(index,{bridgeDir,missionId,roundId})`.

模块归属：后端 Agent Runtime Adapter。完整的上下游边界和建议主责角色见
[`docs/development/MODULE_OWNERSHIP.md`](../../docs/development/MODULE_OWNERSHIP.md)。

## Purpose

This module defines provider-neutral Agent capabilities and dispatch. It lets production workflow code ask what a runtime supports and invoke a logical operation without branching on provider names.

## Public API

| File | Input | Output |
|---|---|---|
| `definitions.mjs` | none | frozen runtime definitions |
| `registry.mjs` | runtime ID and capability | definition/capability inspection |
| `capabilities.mjs` | runtime ID or supported alias | normalized runtime ID and managed-workspace boolean |
| `engine.mjs` | registry and provider clients | provider-neutral invocation engine |
| `usage.mjs` | provider events/usage | canonical token usage |

## Invariants

- A definition declares transport, operation mapping, capabilities, usage semantics, and workspace authority.
- Production admission is capability-based, not provider-name-based.
- Managed-workspace runtimes must define a failure classifier.
- Registry definitions are immutable after construction.
- External runtime aliases are normalized at the boundary (`codex` -> `codex-cli`, `claude` -> `claude-code`, `opencode` -> `opencode-server`); unknown values remain unsupported.
- A Mission permits only one in-flight managed Agent start. Cancellation with an
  unconfirmed resource release is retried at most three times; if the adapter
  still cannot prove release, the projection becomes `needs_human` and blocks
  further workflow mutation until an owner-aware inspection resolves it.

## Non-Responsibilities

- Mission persistence and selection.
- HTTP request handling.
- Candidate Gate decisions.
- TUI rendering.
- C550 execution.

## Side Effects

Definitions, registry, capabilities, and usage normalization are pure. Provider process/network side effects remain in the clients and `agent-runtime.mjs` facade.

## Verification

```bash
npm run test:agent-runtime-registry
npm run test:runtime
npm run test:claude
npm run test:codex
npm run test:opencode
```

Legacy local Claude host recovery uses the immutable [host recovery contract](../claude-host-recovery.md). Capture never releases resources; recovery requires independently verified later same-host Windows boot and leaves remote result/cost unknown.

可选能力 candidateTools 当前由 Claude adapter 声明。启动端冻结原时钟约束的上下文，
通过 [stdio 适配器](../agent-candidate-mcp.md)交付三个候选工具。
工具提交后仍须等进程树释放，并经既有 Workspace Diff 和完整源码摘要准入。
Codex 不声明该能力，继续使用原候选入口。该能力不改变测试队列或测试权限。
