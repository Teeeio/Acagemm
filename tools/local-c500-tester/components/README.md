# TUI Components Module Contract

The shared Brand renders Acagemm on ordinary screens. Agent and execution
settings expose only their production choices; simulation/mock remain facts
on historical Runtime/evidence records, never selectable production settings.
Hardware target identities on Missions are displayed unchanged.
Settings receive backend discovery DTOs from App, display unavailable reasons,
and restrict selection to available entries without changing saved values on read.

OperationDetails receives title, diagnostic lines, scroll offset and viewport;
it renders only Ink elements. physicalDetailLines wraps all original characters
by CJK display width after terminal-control removal; detailCapacity reserves the
header, line range and Esc footer. App owns keyboard paging and return mode.
The component performs no I/O, never retries or changes execution state.

`ContinueMissionForm` receives the original goal, new local goal, source identity,
configured new-Mission budget and viewport. It retains the existing single-column
style with bounded text and Enter/Ctrl+U/Esc controls. App owns creation and the
subsequent ordinary Run command; the form does not alter a completed Mission.
Export receipts use the same paged OperationDetails for complete paths; H can
reopen the last result for its original Mission only.

Dashboard/CurrentStep distinguish a completed generation with no new candidate
from the previous candidate Gate, and show recorded generation versus measured
candidate counts. A quarantined release blocker takes priority over pause text.
Paused work states that existing clocks continue and in-flight work is not
cancelled; an initial reference preparation with no Mission/round clock states
that those clocks have not started. CurrentStep presents current reference
preparation and its validation failure before the generic pause explanation.
G on a released validation failure revalidates existing files without model,
confirmation or resume calls; successful revalidation only offers V/Y.
H opens current reference error details, resource nextAction/identity and action-blocking reasons;
these are read-only DTO projections, not a new resource lifecycle or verdict.

模块归属：TUI Presentation。完整的客户端分层和建议主责角色见
[`docs/development/MODULE_OWNERSHIP.md`](../../../docs/development/MODULE_OWNERSHIP.md)。

## Purpose

These Ink components render production Runtime snapshots. They are presentation-only components and must remain safe for empty, partial, loading, failed, and narrow-terminal states.

Fixed-height rows use the shared `singleLine` projection: terminal controls are
removed and CR/LF/TAB become spaces before clipping. Original DTOs and diagnostic
lines remain unchanged; OperationDetails keeps line boundaries and pages the full
text. Width-aware KeyBar keeps return/exit and the current primary action visible
before secondary hints. Very short settings show the focused field, and the home
page retains its original two entries as unframed rows when cards cannot fit.
The ordinary main/sidebar workspace and four Mission categories remain unchanged.
`tests/tui-small-viewport-test.mjs` checks real Ink component frames from 20×8 to
120×40, long paths, multiline messages/activity and retained diagnostic data using
CPU fixtures only. Application resize/output coordination belongs to App.

MissionSourcePicker row keys bind both role (source removal, included, excluded,
system generated or browse) and path. An excluded run.py and the system-generated
run.py are separate rows; selecting an excluded row cannot reuse its generated
counterpart's React identity. Import eligibility and explicit opt-in stay unchanged.

Dashboard prioritizes the frozen acceptanceSummary label in the compact overview:
primary-only / rollback protection disabled, explicit protected policy, or unknown.
Required measurement profiles are never presented as protected profiles. Form
save/start review and primary-shape hints reflect the selected legacy/protected
configuration without changing the draft or enabling a policy.

## Inputs

`ExecutionSettings` receives the versioned execution settings DTO, local form
state and optional metadata inspection. It displays effective versus pending
backend/Python, host hardware policy, implemented languages and inspection gaps.
App opens it through Shift+E on provider/result pages, preserves connection key input,
and owns all HTTP commands. Details page within small viewports; saving applies
on restart and never changes an existing Mission. See `ExecutionSettings.md`.

- `AgentConnections` renders the model/service wizard from an API document and
  transient local state. App owns `loadAgentConnections`, `connectAgentProvider`,
  `refreshAgentConnectionModels` and `useAgentConnectionModel`; this component
  performs no I/O. Home/list S and workspace Ctrl+S open the searchable provider
  picker when those services exist. Connected accounts form a separate group;
  Enter opens their cached model catalog. New connections use masked API Key
  input, built-in endpoints, and a URL field only for custom providers. Enter
  advances the form, then explicitly connects and reads the model catalog.
  Model search accepts display names or IDs; Enter selects, saves and asks the API
  to apply the model. The resulting `applied` flag determines the visible result;
  reading a catalog is never described as successful inference. Generation still
  requires the local Claude Code execution engine. Uppercase R/Ctrl+R refreshes
  explicitly, uppercase A opens the legacy advanced Agent settings, and Esc goes
  back one step. PageUp/Down and CJK clipping keep the controls visible at 80×12
  and 40×12. Failures preserve editable input and require an explicit retry;
  server error messages are never rendered because they may contain credentials.
  API Key paste strips terminal controls and is limited to 4096 characters. Keys
  appear only as a bounded bullet mask and are cleared after connection or cancel.
  Read-only documents allow cached inspection but reject key entry, connection,
  authenticated refresh and model saves. `agent-connections-form.mjs` owns only
  pure input/filter/paging projections. Injected clients without the new service
  retain the original Agent settings path.

- `AgentSettings` renders the saved-settings DTO, effective request configuration,
  local draft, focus, pending/error message and viewport. App owns the injected
  `loadAgentSettings`/`saveAgentSettings` calls; `agent-settings-form.mjs` owns pure
  field edits. Home/list S and workspace Ctrl+S open this page (workspace S keeps
  its existing stop meaning). Tab/↑↓ select fields, ←/→ select the backend or Codex
  reasoning effort, model text accepts direct input, and Ctrl+U clears to the
  inherited default. Ctrl+S or the Save field submits the expected revision.
  Esc cancels to the originating page. A successful save is for the next launch;
  it never restarts or stops a Mission, and the current effective request remains
  separately visible. Q exits after a successful save while not editing model text.
  Failures retain input; 409 blocks another write until explicit Ctrl+R refresh.
  Refresh preserves dirty fields and incorporates unchanged fields from the newer
  revision. Ordinary runtime snapshot refresh never reloads the form. Read-only
  responses allow inspection only. Compact viewports show one focused field and
  keep save/cancel hints visible at 80×12 and 40×12; no key, URL or login form is
  exposed. This component performs no HTTP, filesystem or process access.

- `MissionSourcePicker` is a terminal-only browser with a shared `sourcePickerRows` projection for rendering and keyboard handling. `purpose:baseline` selects one .py file with Enter; a new material selection first opens final source review before binding; normal mode stages multiple files or a folder for visible confirmation. `sourcePickerActions` defines focusable browse/folder/review/locations/apply/cancel buttons; `actionIndex=-1` focuses rows. Review supports removing a selected source, and baseline review lists imported eligible files. No native dialog or editable path is rendered. App owns reads and draft updates; cancellation never applies staged changes.

- `MissionHistory` receives the canonical evaluation export, section/scroll state,
  viewport and message. It renders five bounded sections with visible snapshot
  identity and paging keys. Missing cost, timings, performance and memory remain
  unknown. It performs no I/O, does not calculate Gate decisions, and never reads
  the dashboard's truncated recent-history window as complete history.

- Preparation records in `state.missionDrafts` appear as `kind:draft` / 待配置.
  App opens their versioned form through Production API without Mission selection.
  Managed generic forms offer Ctrl+S to save incomplete preparation; Enter retains
  complete-contract validation. Components still perform no I/O.
- New forms expose cosine tolerance and only output-dtype override rows. Layout
  choices are validated against rank; ms goals display their converted us value.

- Read-only snapshot DTOs from `tui-state.mjs`.
- Viewport dimensions from Ink.
- Local form/message/busy state.
- `MissionEntry` renders `home` or `missions` from read-only snapshots plus local `choice`, `selectedId`, `loaded`, `message`, `busy` and `viewport`. `missionEntryRows` projects Mission metadata and shares `deriveTuiViewModel` status semantics with the workspace, preserving terminal Mission status; `focusedMission` resolves focus by ID, then active ID, then first row. Lists page around focus, tolerate empty/loading/failed state, and never select or start a Mission themselves.
- `CreateMissionForm` renders the pure navigation from `mission-configuration.mjs`. The ordinary page retains four categories: 任务与素材, 张量与语义, 测试与性能 and 确认提交. configurationBackend and configurationAgent remain first; Enter returns openExecutionSettings/openAgentSettings without changing the draft. Each category keeps its existing rows and colors. Materials/import/architecture, test/tolerance/measurement/acceptance details, and budget have independent configurationAdvanced:materials/tests/submit actions, collapsed initially. Semantic fields remain required and accessible through the original editor, without an empty advanced section. The test summary expands only tests and focuses seed. There is no mode or fixed-example picker on the ordinary route. Saved legacy fixed drafts retain their original Profile rendering.

  `missionConfigurationFields(draft, editor, presentation)`,
  `deriveMissionConfiguration(draft, index, viewport, editor, presentation)` and
  `editMissionConfiguration({... , presentation})` share the transient
  `{advancedGroups, executionSettings, agentSettings}` context. advancedGroups is
  an array of expanded category IDs, belongs only to the current UI, and is never
  serialized into the draft or Mission. The two settings
  documents are existing GET DTOs; effective values, host restrictions and pending
  restart status are separate from the Mission specification. Missing documents
  show 沿用运行配置. App owns opening/returning from the existing settings pages;
  execution settings support the same Enter/Ctrl+S save action. These navigation
  functions perform no HTTP, filesystem, Runtime or provider operation.

  configurationSemantics and configurationShapes open aggregate lists, then the
  original tensor/shape item editors. Done/Copy/Delete and Set Primary preserve
  their existing validation and identities. Esc returns to the corresponding
  overview summary; Ctrl+S saves through the existing API. PgUp/PgDn switches
  categories in the overview and pages within a child editor. Tab/↑↓ selects rows
  across categories. Only reviewSubmit creates a Mission. Hidden validation errors
  return the necessary editor/advancedGroups and original field index. The
  review still exposes semantics, tensors, shapes, all correctness/tolerance and
  measurement values, reference, protection policy, execution and budget. Form
  strings, serializers and fixed Profile matrices are unchanged. Generic views
  reserve rows minus nine for content and retain the original compact group tabs
  and a separator, without nested borders;
  80/100/120-column and 12/24/30-row frames retain the footer.

  Field rows supply explicit `required` and `recommended` booleans. Required
  labels retain `* 必填` after filling and outside focus; missing and invalid
  required values show `待填` / `无效` in addition to warm/error colors. Optional
  inputs show `可选`; software/navigation commands do not acquire a required
  marker. Aggregated semantics/tests/performance rows expose the original required
  fields and validation; collapsing them does not weaken admission.
  A valid recommended value shows `推荐`, and its focused detail starts
  with `推荐 · 可编辑` before the current value. `testRecommendationSummary`
  displays the submitted parameter summary; `testRecommendations` renders the
  existing explicit fill-missing action. The component never assigns defaults
  or changes a saved draft. Labels are clipped before their requirement marker,
  within the existing row and chrome budgets, so markers and footer remain
  usable without ANSI color at 80×24, 100×30 and narrow widths.

- `Dashboard` retains the original framed workspace: the main column contains current step, recent candidates, activity and events; wide terminals also show the Task, Current best, Evidence, Semantics and Usage sidebar. The full-width workflow remains below these panels. Frames use their real content height instead of stretching an empty area. On short terminals the current reference/error/release step receives space before secondary panels. An unconfirmed reference omits only its repeated status line already shown in the banner, preserving the original error, clock, explicit action and baseline evidence; narrow terminals use the original compact overview. Frozen acceptance summaries, generation counts and business outcomes remain read-only facts. `dashboardKeyItems(view,width)` preserves every authorized view.hotkeys item on wide terminals, with the footer wrapping into bounded rows. Narrow terminals retain H/M/Q and current G/V/Space/T/F/R/A actions as room allows; no hidden item changes command admission. `MissionEntry` retains the original rounded home cards, selected-task detail frame, full settings/navigation menu and ID-based paging; only card spacing and long-text clipping change.
- `WorkflowTopology.mjs` holds pure content builders used by the Dashboard (no borders, no timers). `workflowChains`, `flowStage` and `FlowLines` render a compact preparation→iteration flow in one or two lines, preserving stage focus, pause/human/terminal state, real round and loop identity. Short viewports omit the expanded chain. `CurrentStep` retains meaningful progress, baseline/reference errors and release notices. `CandidateLines` and queue rows retain original identity/progress/cache/note projections. The only animated element remains WorkflowActivityIndicator; this layout changes no workflow, clock, evidence or reference-preparation guard.
- `chrome.mjs` holds the shared theme (accent `#fab283`, secondary, muted, ok/warn/error) and primitives (`Brand`, `HeaderLine`, `Rule`, `Panel`, `panelContentWidth`, `KeyBar`, `hotkeyChip`) plus CJK-aware `displayWidth`/`padDisplay`/`clipDisplay`. `Panel` draws `╭─ 标题 note ─╮` over a round border without top edge (2 lines of chrome) or, unframed, a `── 标题 ──` rule with an indented body (1 line). All screens use these instead of ad-hoc colors or borders. `renderDashboardSnapshot` in `tui-state.mjs` (text snapshot) is unaffected by this styling and keeps its English banner text.

## Outputs

Tensor shape and per-axis rows expose size-binding hints: repeated symbols require equal extents, shared symbols bind across inputs/outputs, and different letter case denotes different symbols. These are informational, not a ban on square tensors. Invalid numeric/name text remains visible with validation feedback; it is never silently filtered into a different valid value. Dimension symbols are user-defined ASCII identifiers and do not name physical layout axes.

- Ink React element trees only.

## Invariants

- Managed generic forms offer “自动选择开源基线” as the reference default when no baseline file is selected, explaining that operator semantics, hardware backend and available dependencies select the open-source implementation, with explicitly labelled naive-reference fallback. No implementation library is implied by the form. Its existing `agent` field value and workflow remain unchanged; legacy drafts with a baseline file still use file import. The reference preview reuses read-only paged `OperationDetails`; V is optional and Y is removed. New preparation requests arm backend automatic continuation after contract and release checks. An old ready reference uses the normal Space/Run path without an extra confirmation. Pending continuation displays preparation activity, not the draft's internal pause; explicit pause cancels it. An attempted continuation awaits receipt inspection without automatically retrying. Saving a draft starts no Agent; rendering and snapshot polling never start work.

- Components do not call HTTP, spawn processes, read files, or mutate Runtime state.
- Workflow labels come from `ui-labels.mjs`.
- Dashboard layout derives from `tui-layout.mjs`; entry/list paging and simple form paging derive from their read-only viewport dimensions. All must stay within supported viewports.
- Dynamic activity indicators must clean up timers on unmount.

## Verification

```bash
npm run test:local-c500-tui-logic
npm run test:local-c500-tui-spinner
npm run test:local-c500-tui-viewport
npm run test:semantic-tui-extreme
npm run test:generic-tui-form
node tests/agent-settings-tui-test.mjs
node tests/mission-form-clarity-tui-test.mjs
```
