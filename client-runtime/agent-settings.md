# Agent launch settings

`normalizeAgentSettings(input)` accepts exactly `mode`, `claudeModel`,
`codexModel`, and `codexReasoningEffort`. Modes are `claude-code` and `codex-cli`.
Models are empty or at most 128 ASCII letters, digits, periods, underscores,
colons, hyphens and slashes. An optional opaque connectionId references the separate local connection store; API keys are never accepted here. Reasoning is empty or one of `none`, `minimal`, `low`,
`medium`, `high`, `xhigh`, `max`, `ultra`. Invalid input produces a bounded
`AGENT_SETTINGS_INVALID` error without echoing submitted values.

`agentSettingsFromEnvironment(environment)` projects only these requested
settings and normalizes the runtime alias. It does not read host CLI files,
credentials, or observed provider routing. An empty model inherits CLI/host
defaults; it is not proof that a default model is available.

`agentSettingsDisabledReason(environment)` identifies simulation/mock,
attach-only, controlled experiment, pinned in-container, retirement maintenance,
and unsupported Agent modes. An experiment root or manifest digest alone marks
the launch as fixed. Those runs retain their existing launch identity.

`applyAgentSettingsEnvironment(environment, settings)` returns a copied
environment with the saved settings applied. Empty fields delete their model
or reasoning variables; the Codex model alias is also removed. When connectionId is present, the launch adapter applies its separately stored authentication before child process imports. Other authentication,
permissions, hardware, paths and other environment fields are unchanged.

No function performs effects, selects a hardware backend, or changes a running
Agent. These are shared launch configuration contracts, not workflow rules.
