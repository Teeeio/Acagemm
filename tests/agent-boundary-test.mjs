import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareAgentBoundary } from '../client-runtime/agent-boundary.mjs';
import { buildCandidateGenerationPrompt } from '../client-runtime/candidate-generation/prompt.mjs';
import { resolveClaudeToolSurface, CLAUDE_WRITE_TOOLS, CLAUDE_SHELL_TOOLS } from '../client-runtime/claude-permission-surface.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'operator-agent-boundary-'));
const workspace = path.join(root, 'mission', 'repository');

try {
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'MISSION.md'), '# mission\n', 'utf8');
  const boundary = await prepareAgentBoundary({ workspace, role: 'iteration', roots: { workspace } });
  assert.deepEqual(JSON.parse(boundary.environment.OPERATOR_AGENT_ROOTS), { workspace: path.resolve(workspace) });
  // 文案不得断言「本阶段没有 shell」：codex 的 shell 默认开着，那种断言在它那一侧是假话。
  assert.match(boundary.toolInstruction, /to reach outside the granted roots/);
  assert.doesNotMatch(boundary.toolInstruction, /Do not use a local shell/);
  // 也不得声称「工具只能访问已授予根内的路径」：codex 沙箱全盘可读，claude 的 Read 实测能读到
  // cwd 与全部 --add-dir 之外。声明必须写成约束，而不是一句做不到的能力断言。
  assert.doesNotMatch(boundary.toolInstruction, /may access only/);
  assert.match(boundary.toolInstruction, /even if a tool can reach further/);
  assert.match(boundary.toolInstruction, /Never assume that a requested file already exists/);
  assert.match(boundary.toolInstruction, /Create missing files/);
  assert.ok((await readdir(workspace)).includes('.git'));
  assert.equal((await readdir(workspace)).includes('.codex'), false);

  // 授予只读根时，边界说明必须如实描述，不能一边 --add-dir 一边说「只有 workspace」。
  const sourceRoot = path.join(root, 'sources');
  await mkdir(sourceRoot, { recursive: true });
  const researchBoundary = await prepareAgentBoundary({ workspace, role: 'research-acquire', roots: { workspace, sourceRoot } });
  assert.match(researchBoundary.toolInstruction, /READ-ONLY reference root/);
  // 只读根必须带上它真实的目标路径，否则研究员拿不到可用的清单位置。
  assert.ok(researchBoundary.toolInstruction.includes(`sourceRoot (READ-ONLY reference root): ${sourceRoot}`));
  assert.doesNotMatch(researchBoundary.toolInstruction, /The only filesystem root assigned to this Agent/);
  assert.match(researchBoundary.toolInstruction, /ONLY root you may write to/);
  assert.deepEqual(JSON.parse(researchBoundary.environment.OPERATOR_AGENT_ROOTS), { workspace: path.resolve(workspace), sourceRoot: path.resolve(sourceRoot) });
  // 只有 workspace 时保持原文，主迭代边界不变。
  assert.match(boundary.toolInstruction, /The only filesystem root assigned to this Agent/);

  // P1-3：工具说明必须与运行 Provider 的真实工具面一致。此前同一份 prompt 里同时存在
  // 绝对禁令（prompt.mjs 的 "never use ... a local shell"）与条件化边界说明，而绝对禁令在
  // Codex 一侧是假话：它的 shell_tool 默认开着，且它唯一的结构化编辑工具就是 apply_patch。
  // 没有任何测试拥有「prompt 文本 ↔ 真实工具面」的一致性，所以那句话一直没有被测出来。
  // 这里按 Definition of Done 断言：没有 Provider 入参的 prompt 必须只写两侧都成立的约束。
  const composedPrompt = buildCandidateGenerationPrompt({
    mission: { id: 'MIS_BOUNDARY', goal: 'g', metric: 'latency p50', hardware: ['nvidia-gpu'], implementation: { id: 'pytorch-python' } },
    workspace,
    baseline: { status: 'complete', kind: 'pytorch_reference', oracleRunPy: 'def run(): pass' },
    testMatrix: {},
    workspaceInventory: ['MISSION.md'],
    boundaryInstruction: boundary.toolInstruction,
  });
  // 不得禁止某个 Provider 实际在用的写入能力。
  assert.doesNotMatch(composedPrompt, /never use[^.]*a local shell/i);
  assert.doesNotMatch(composedPrompt, /never use[^.]*apply_patch/i);
  assert.doesNotMatch(composedPrompt, /Do not use a local shell/);
  // 不得把某个工具写成唯一可行路径：node_repl 不在 Claude 的允许工具面里。
  assert.doesNotMatch(composedPrompt, /node_repl/);
  // 这条断言必须对着真实工具面推导函数写，否则「prompt 提到的工具确实被授予」只是又一次自述。
  const claudeSurface = resolveClaudeToolSurface({ role: 'iteration', writableDirectories: [workspace], readOnlyDirectories: [] });
  assert.ok(!claudeSurface.allowedTools.split(',').includes('node_repl'), 'node_repl must not be named while the Claude surface does not allow it');
  // 而 prompt 里合法写入路径提到的两类能力，Claude 侧确实持有写工具；Codex 侧 shell 默认开着。
  assert.equal(claudeSurface.writeToolsWithheld, false);
  for (const tool of CLAUDE_WRITE_TOOLS) assert.ok(claudeSurface.allowedTools.split(',').includes(tool), `${tool} must be present on a writable surface`);
  for (const tool of CLAUDE_SHELL_TOOLS) assert.ok(claudeSurface.disallowedTools.split(',').includes(tool));
  // 写入路径仍然被要求落在工作区内，边界约束没有被这次修改削弱。
  assert.match(composedPrompt, /inside the Workspace is a normal generation path/);
  assert.match(composedPrompt, /outside the granted Workspace roots/);
  assert.match(composedPrompt, /to reach outside the granted roots/);
  console.log('[agent-boundary] isolated cwd contract and provider tool-surface consistency passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
