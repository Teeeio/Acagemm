# Iteration session selection

`selectIterationResume({state,mission,runtimeMode,workspace})` is a pure host
selection made before the previous run is reset. It returns the original
`resumeThreadId` and `resumeSourceRunId`, or nulls for a first start. Automatic
and manual continuations share this rule. Each continuation creates a new run;
the conversation is not evidence and does not renew any budget.

Only the same Mission, managed runtime and exact Workspace may continue. Current
Agent identity takes precedence over archived runs. Fixed-round arming may retain
the selected pair on the existing Agent while clearing its active run ID.
Missing sessions and conflicting identities fail explicitly, without a fresh
session fallback. A confirmed never-started first attempt may start normally.
Legacy snapshots without a Workspace field retain their recorded source run;
the provider verifies its persisted Workspace before dispatch. New runs and
archives include Workspace explicitly.

Reference fixtures and the explicitly frozen
`claude-controlled-confined-fresh-session-v3` experiment policy retain their
original fresh-session semantics. Directory/permission isolation by itself does
not disable continuation. Provider adapters verify the recorded source run and
the actual resumed session; this selector performs no I/O or provider call.
