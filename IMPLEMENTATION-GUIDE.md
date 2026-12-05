# DSH Overdrive · 实施指南 v0.4

> **给谁看**：负责落地的 coding agent（GPT-6.2 或同级），能跑终端、改文件、装插件。
> **目标**：在 `C:/path/to/dsh-overdrive` 做出可安装的 `dsh-overdrive` 双面插件，覆盖 v0.4 全量。
> **读法**：从 M0 开始，按顺序做。每个 Task 都有验收命令；**不许跳步，不许猜 API**。
> **遇到对不上的地方**：先按「自主解决授权」试文档化替代（最多 2 条，记录在 `WORKLOG.md`）；仍不通、或会改架构/已定决策/安全边界，才写 `BLOCKED.md` 停下。不要自己发明 `ctx.xxx`。
> **已定决策**：见 `DECISIONS.md`，不要再问。
> **路径占位**：`C:/path/to/dsh-overdrive` 指本仓库本地路径；`%USERPROFILE%` / `%APPDATA%` / `%LOCALAPPDATA%` 是 Windows 环境变量；`~/.dsh` 是 DSH home；`<workspace>` 是运行任务的 workspace 根。

---

## 0. 十条硬规则

1. **不改 DSH 安装目录**（`AppData/Roaming/npm/node_modules/@deepseek-ai/*`、Desktop 的 `resources/`）。所有代码只在 `C:/path/to/dsh-overdrive`。
2. **不新增常驻进程、不建 Named Pipe、不加 SQLite。** 架构就是 DSH 进程内的一个插件。
3. **运行状态只写会话记录** `plugin:overdrive/run`（完整 RunState 快照）。不要另建 `state.json` 当第二事实源；大产物才落文件。
4. **每个工作 Agent 用 `spawn`（全新上下文）**，不用 `fork`；输入只来自步骤声明的 inputs。
5. **派发前必须有有效审批**：`planHash` 与 `revision` 对得上，否则拒绝。
6. **结果未知的步骤不盲目重试**：标 `NEEDS_ATTENTION`，有副作用的步骤等用户确认。
7. **手上有 open turn 才能调 `ctx.approval.request`**；工具 `execute` 里正好有。
8. **子代理结果必须 `stopReason === 'completed'`** 才算完成；否则按 `STEP_FAILED` 处理。
9. **UI 只读投影**：客户端不直接读 Host 文件，不猜状态；投影里没有的就加事件。
10. **测试先于真模型**：先用 fake ctx + fake subagent 跑通，再装进 DSH 用 `deepseek-flash` 做小烟测。

---

## 1. 你要做什么（一句话）

用户在 DSH 的 DeepSeek 对话里说任务 → 模型调用 `overdrive_plan` 交一份完整计划 → 用户在计划卡上批准 → Host 用 `ctx.jobs` 在后台按 DAG 派发子代理（每个子代理可指定不同模型）→ 进度写会话记录并投影到 UI → 结束后把结果交回原会话。

**全量包含**：计划/审批、动态主管、混合编组、独立上下文、检查点恢复、结果回原会话、计划卡、Command Center、每个 Agent 面板（应用内窗口）、极致模式计算账本。

**不做**：跨机器、OS 级多窗口、独立后台守护进程、通用工作流编辑器。

**已定产品决策（2026-12-06，不要再问）**：

1. **每个模型一个窗口 = 应用内面板**：Command Center 内每个参与 Agent 一个可打开面板；不做 OS 级多窗口。
2. **DSH 关闭后不继续执行**：任务只在 DSH 进程存活期间跑；重启用会话记录恢复。
3. **默认共享工作区 + 串行写**：不做 worktree 隔离；writer 步骤串行，`writeScope` 做提示与工具守卫。
4. **默认 4 人、并发 2、单 run 200k token**：全部可配置，默认值可调。

详见项目根 `DECISIONS.md`。

---

## 2. 环境事实（已在本机核对）

| 项 | 值 |
| --- | --- |
| OS | Windows 11 |
| DSH CLI | `0.2.1-rc.2`（`dsh --version`） |
| DSH 包目录 | `%APPDATA%/npm/node_modules/@deepseek-ai/` |
| DSH_HOME | `~/.dsh` |
| Desktop profile | `~/.dsh/profiles/desktop`（**Electron 独占，CLI 的 `dsh plugin --profile desktop` 会被拒绝**） |
| Web profile | `~/.dsh/profiles/web`（CLI 可管理） |
| 参考插件 | `C:/path/to/dsh-human-agent/`（纯 JS 双面插件，无构建） |
| 项目路径 | `C:/path/to/dsh-overdrive/` |

**Web profile 已确认包含**：`dsh-jobs-local`、`dsh-session-persistence-jsonl`、`dsh-session-checkpoint-policy`、`dsh-session-projection`、`dsh-session-projection-cache`、`dsh-user-approval`、`dsh-commands`、`dsh-subagent`、`dsh-subagent-spawn-in-process`、`dsh-tool-jobs`、`dsh-tool-workflow`。

**Desktop profile 已确认包含**：`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`@deepseek-ai/dsh-experimental-agent-team-profile`，以及一堆第三方插件。`dsh-human-agent` 以 `link:C:/path/to/dsh-human-agent` 挂在 `dependencies`，并在 `dsh.profile.bundles` 里。

**已验证的 dev 循环**：

```sh
# patch 能组合、本地 JS 文件能被解析成 file:// URL
dsh --profile web --patch "C:/path/to/dsh-overdrive/scratch/cordis.patch.yml" --dump-config
# 输出里应有：- id: overdrive-scratch / name: file:///C:/path/to/dsh-overdrive/scratch/plugin.js
```

**尚未验证、必须 M0 验证**：第三方插件里 `appendPluginRecord` 的真实行为、`ctx.sessionProjections.register` 的第三方注册、`ctx.subagents.startActivation` 在 Desktop/Agent Teams 组合下的行为、`ctx.jobs.start` 在 Desktop 下的行为、Desktop 插件安装后的客户端 bundle 加载。

---

## 3. 项目结构

```
C:/path/to/dsh-overdrive/
  package.json
  cordis.patch.yml
  index.js                 # Host 入口
  client.js                # Client 入口（window.__ModuleLoader__）
  lib/
    config.js              # 默认配置 + 校验
    ids.js                 # runId / approvalId / dispatchId 生成
    plan.js                # 计划 schema 校验 + 规范化
    hash.js                # canonical JSON + sha256
    events.js              # plugin:overdrive/run 事件读写
    store.js               # projection 注册 + stateOf 读取
    state.js               # RunState 构造/状态机转移
    scheduler.js           # DAG、就绪集合、并发、取消
    dispatch.js            # ctx.subagents.startActivation
    context.js             # 提示词组装 + 产物路径
    policy.js              # 模型/工具/路径/预算校验
    recovery.js            # session/created 恢复 + 未知结果
    delivery.js            # 最终交付文本/节点
    commands.js            # /overdrive approve|reject|cancel|status
    tools.js               # overdrive_plan|start|status|report|cancel
    util.js                # 文件、原子写、文本提取、错误
  locale/
    zh.json
    en.json
  test/
    verify.mjs             # fake ctx 跑 host
    fake-subagent.mjs      # 假 subagent provider
    client-sim.mjs         # 假 window + 假 React 跑 client
    fixtures/
      plan-basic.json
      plan-extreme.json
  README.md
```

**代码风格**：纯 ESM JavaScript，不引入 TypeScript/构建步骤。与 `dsh-human-agent` 保持一致。可选 JSDoc。

---

## 4. 骨架：先让它加载（M1 的第一个 Task）

### 4.1 `package.json`

```json
{
  "name": "dsh-overdrive",
  "version": "0.4.0",
  "private": true,
  "description": "DSH Overdrive: plan-approved multi-model agent orchestration for DeepSeek Harness",
  "type": "module",
  "main": "index.js",
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",
    "./cordis.patch.yml": "./cordis.patch.yml",
    "./locale/*.json": "./locale/*.json",
    "./package.json": "./package.json"
  },
  "files": [
    "index.js",
    "client.js",
    "lib/*.js",
    "locale/*.json",
    "cordis.patch.yml",
    "README.md"
  ],
  "engines": { "node": ">=20.0.0" },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": {
      "platform": "web",
      "immediately": true,
      "inject": [
        "@deepseek-ai/dsh-client-ui-conversation",
        "@deepseek-ai/dsh-client-ui-tool",
        "@deepseek-ai/dsh-client-ui-layout",
        "@deepseek-ai/dsh-client-ui-session",
        "@deepseek-ai/dsh-client-ui-commands",
        "@deepseek-ai/dsh-client-locale"
      ]
    }
  },
  "dependencies": {
    "zod": "^4.6.7"
  },
  "scripts": {
    "test": "node test/verify.mjs && node test/client-sim.mjs"
  }
}
```

> `dsh.client.inject` 只是元数据；真正等待服务的是 `client.js` 里返回对象的 `inject` 数组。两处都写，保持一致。
>
> **安装前先在项目根跑 `npm install`**。Desktop 的 `link:` 安装不会替你装依赖；没有 `node_modules/zod` 时，投影注册会直接 import 失败。
>
> `react` 不要写进 `dependencies`/`peerDependencies`：客户端 `require('react')` 由 DSH 模块加载器提供，和 `dsh-human-agent` 一样。

### 4.2 `cordis.patch.yml`

```yaml
# dsh-overdrive bundle patch: 插入 Host 插件行
- insert:
    - id: dsh-overdrive
      name: 'dsh-overdrive'
      config:
        maxRunsPerSession: 1
        maxSteps: 12
        maxAgents: 4
        maxConcurrency: 2
        defaultMaxTokens: 200000
        defaultMaxWallClockSec: 1800
        artifactInlineBytes: 16384
        retentionDays: 30
        probes: false
```

### 4.3 `index.js`（最小可加载）

```js
export const name = 'dsh-overdrive'

export const inject = [
  'tools',
  'systemPrompt',
  'commands',
  'sessions',
  'agents',
  'subagents',
  'llm',
  'approval',
  'jobs',
  'sessionProjections',
]

export function apply(ctx, config = {}) {
  ctx.logger?.info?.('[dsh-overdrive] loaded')
  // 后续 Task 在这里注册 tools / commands / projection / recovery
}
```

### 4.4 `client.js`（最小可加载）

```js
window.__ModuleLoader__.load({
  id: 'dsh-overdrive',
  factory(require) {
    const React = require('react')

    return {
      name: 'dsh-overdrive-client',
      inject: ['slots', 'locale', 'remote', 'remote.commands', 'layout', 'sessions'],
      apply(ctx) {
        ctx.logger?.info?.('[dsh-overdrive] client loaded')
      },
    }
  },
})
```

### 4.5 加载验收

**Web**：

```sh
dsh plugin --profile web add C:/path/to/dsh-overdrive
dsh --profile web --dump-config | grep -A 3 dsh-overdrive
```

**Desktop**：

- 方式 A：打开 Desktop 的插件页，安装本地包 `C:/path/to/dsh-overdrive`。
- 方式 B：编辑 `~/.dsh/profiles/desktop/package.json`：
  - `dependencies` 加 `"dsh-overdrive": "link:C:/path/to/dsh-overdrive"`
  - `dsh.profile.bundles` 加 `"dsh-overdrive"`
  - 重启 Desktop。
- 看日志有 `[dsh-overdrive] loaded`。

**验收**：插件出现在插件列表；启动日志有 loaded；客户端日志有 client loaded。**没到这一步，不要写业务代码。**

---

## 5. API 事实表（照抄，不要改名字）

以下签名来自 `0.2.1-rc.2` 的 `lib/types/*.d.ts`。导入路径就是包名。

### 5.1 工具

```js
ctx.tools.register({
  name: 'overdrive_plan',
  description: '...',
  parameters: { type: 'object', additionalProperties: false, properties: { /* ... */ } },
  output: {
    schema: { type: 'object', additionalProperties: false, required: ['runId'], properties: { runId: { type: 'string' } } },
    render(args, value) { return [{ type: 'text', text: `计划已生成：${value.runId}` }] },
    presentationMeta(args, value) { return { runId: value.runId, planHash: value.planHash, plan: value.plan } },
  },
  async execute(args, exec) {
    // exec.agent: Agent
    // exec.signal: AbortSignal
    // exec.callId / exec.rootCallId
    return { runId: '...' }
  },
})
```

- `output.presentationMeta(args, value)` 的返回值会进入 `ToolResultNode.meta`，客户端计划卡就读它。
- `execute` 只能返回 `output.schema` 允许的 JSON。

### 5.2 会话 / Agent

```js
const session = exec.agent.session
const sessionId = session.id
const cwd = session.header.cwd ?? process.cwd()   // header.cwd 是可选的

const live = ctx.sessions.get(sessionId)       // Session | undefined
const agent = ctx.agents.get(sessionId)        // Agent | undefined
```

### 5.3 自定义会话记录（唯一事实源）

**先解决宿主模块解析。** 外部插件**不能**直接 `import '@deepseek-ai/dsh-session'`（本地路径解析不到）；也**不要**用 npm 装一份 `@deepseek-ai/dsh-session` 依赖，`appendPluginRecord` 内部会访问 `session.#appendRecord`，私有字段的 brand check 会拒绝另一个模块实例。必须拿到宿主进程里**同一份**模块。

新建 `lib/dsh.js`：

```js
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

let sessionModule

function anchors() {
  return [
    process.argv[1],                 // Web CLI: .../@deepseek-ai/dsh/lib/bin.js
    process.execPath,                // Desktop: Electron 可执行文件
    process.resourcesPath            // Desktop: .../resources
      ? join(process.resourcesPath, 'runtime', 'cli', 'package.json')
      : undefined,
    join(dirname(process.execPath), 'resources', 'runtime', 'cli', 'package.json'),
  ].filter(Boolean)
}

// 首选：Node 22 的 require(ESM) 可以同步拿到宿主的 ESM 模块
export function loadDshSessionSync() {
  if (sessionModule) return sessionModule
  let last
  for (const anchor of anchors()) {
    try {
      const req = createRequire(anchor)
      sessionModule = req('@deepseek-ai/dsh-session')
      return sessionModule
    } catch (error) {
      last = error
    }
  }
  throw new Error(`无法解析宿主 @deepseek-ai/dsh-session；最后错误：${last?.message}`)
}

// 备选：只有 require 报 ERR_REQUIRE_ESM 时才用，调用方必须 await
export async function loadDshSessionAsync() {
  if (sessionModule) return sessionModule
  let last
  for (const anchor of anchors()) {
    try {
      const req = createRequire(anchor)
      const entry = req.resolve('@deepseek-ai/dsh-session')
      sessionModule = await import(pathToFileURL(entry).href)
      return sessionModule
    } catch (error) {
      last = error
    }
  }
  throw new Error(`无法解析宿主 @deepseek-ai/dsh-session；最后错误：${last?.message}`)
}
```

用法（同步、最稳）：

```js
import { loadDshSessionSync } from './dsh.js'
const { appendPluginRecord, pluginRecordOf } = loadDshSessionSync()

appendPluginRecord(session, 'plugin:overdrive/run', { run })
```

> **已在 Web CLI 验证**：`createRequire(process.argv[1])('@deepseek-ai/dsh-session')` 返回 `appendPluginRecord: function`。Desktop 的锚点必须在 M0 用 `overdrive_probe_record` 实测；如果 Desktop 失败，先写 `BLOCKED.md`，不要退回 npm 副本。

- 类型名必须是 `plugin:` + 小写段（`a-z0-9._-`，每段以字母/数字开头）。
- payload 必须可无损 JSON 序列化。
- 记录是 log-only、`ignorable`，不进模型上下文，resume/fork 会保留。
- 读回：`pluginRecordOf(event)?.data`。
- **不要**用已废弃的 `session.snapshotEvents()` / `ownEvents()` 做新逻辑。

### 5.4 投影（UI 状态）

```js
import { z } from 'zod'

ctx.sessionProjections.register({
  key: 'overdrive',
  stateSchema: z.object({ runs: z.record(z.string(), z.unknown()) }),
  init: () => ({ runs: {} }),
  apply(state, event) {
    if (event.type !== 'plugin:overdrive/run') return state
    const run = event.data?.run
    if (!run?.runId) return state
    return { ...state, runs: { ...state.runs, [run.runId]: run } }
  },
  wire: {
    viewSchema: z.object({ runs: z.record(z.string(), z.unknown()) }),
    view: (state) => state,
  },
  stateVersion: 1,
})
```

- `apply` 必须同步；不关心的事件**返回同一个 state 引用**。
- 读 Host 状态：`ctx.sessionProjections.stateOf(session, 'overdrive')`。
- 客户端：`useProjection('overdrive')`（会话作用域）或 `useSessions((s) => s.projectionsBySession[sid]?.values.overdrive)`（全局）。
- **事件必须携带完整后置状态**（whole-value rule），不要只发 delta。

### 5.5 子代理派发

```js
const activation = await ctx.subagents.startActivation({
  provider: 'spawn',
  label: `${step.role}:${step.id}`,
  request: {
    parent: execAgent,
    cwd: workspaceRoot,
    prompt: [{ type: 'text', text: prompt }],
    agentOptions: {
      provider: step.model.provider,
      model: step.model.model,
      ...(step.model.reasoningEffort ? { reasoningEffort: step.model.reasoningEffort } : {}),
      ...(step.model.maxTokens ? { maxTokens: step.model.maxTokens } : {}),
    },
    // 可选：agentPreset: 'overdrive-reader'
  },
  signal,
  delivery: 'caller',
})

try {
  const result = await activation.result
  if (result.stopReason !== 'completed') throw new Error(`STEP_FAILED:${result.stopReason}`)
  const text = result.output.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
} finally {
  await activation.dispose()
}
```

- `delivery: 'caller'`：结果只给调用方，不通知父模型。
- `agentOptions` 需要 provider 声明 `agentOptions` 能力；`spawn` 支持。
- 同一步骤的后续追问可以用 `ctx.subagents.sendMessage(sender, childId, content, { signal })`，但 v0.4 默认一次性步骤，不开放自由聊天。

### 5.6 模型目录

```js
const providers = ctx.llm.listProviders()          // [{ id, name }]
const models = await ctx.llm.listModels(provider.id) // [{ provider, id, name, description?, inputModalities? }]
```

### 5.7 审批

```js
const outcome = await ctx.approval.request({
  agent: exec.agent,
  toolName: 'overdrive_start',
  callId: exec.callId,
  reason: `启动 Overdrive：${plan.goal}（${plan.steps.length} 步）`,
  signal: exec.signal,
})
// outcome: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
if (outcome !== 'allowed-once') throw new Error(`APPROVAL_${outcome}`)
```

- **必须在未结束的 turn 内调用**；工具 `execute` 满足。
- `/overdrive approve` 命令本身是用户动作，直接用命令处理器启动，不再二次弹审批。

### 5.8 后台任务

```js
const jobId = ctx.jobs.start({
  kind: 'overdrive',
  label: `Overdrive: ${plan.goal}`,
  owner: session.id,
  toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
  run(job) {
    const controller = new AbortController()
    const done = executeRun({ ctx, session, run, signal: controller.signal, job })
    return {
      cancel(reason) { controller.abort(new Error(reason || 'cancelled')) },
      done,
    }
  },
})
```

- `run(job)` 必须同步返回 `{ cancel, done }`；`done` 解析为 `{ status: 'completed' | 'killed' | 'failed', detail?, result? }`。
- 进度：`job.updateProgress('3/5')`；日志：`job.append('...', { channel: 'log' })`。
- 需要 profile 有 `dsh-tool-jobs`（Web 已确认；Desktop 由 base 提供）。

### 5.9 命令

```js
ctx.commands.register({
  name: 'overdrive',
  description: 'Overdrive 控制：approve / reject / cancel / status',
  input: { hint: 'approve <runId> <planHash> | reject <runId> | cancel <runId> | status <runId>' },
  async handler({ agent, rawInput }) {
    // 解析 rawInput；用 agent.session 定位 run
    return { kind: 'success', text: '已批准并启动' }
  },
})
```

### 5.10 客户端槽位

**工具卡（计划卡/运行卡）**：

```js
ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
  name: 'tool.call.toolview',
  key: 'overdrive_plan',
  locale: NS,
  inject: (sessionId) => ({
    approve: (runId, planHash) =>
      ctx.remote.commands.execute(sessionId, `/overdrive approve ${runId} ${planHash}`, []),
    reject: (runId) =>
      ctx.remote.commands.execute(sessionId, `/overdrive reject ${runId}`, []),
    open: (runId) => {
      selectedRun.set(runId)
      ctx.layout.selectPanel(PANEL_ID)
    },
  }),
}, PlanCard))
```

组件 props：`phase`（`preparing` / `start` / `result`）、`block`、`callId`、`toolName`、`sessionId`、`useProjection`，以及 `inject` 里的 `approve/reject/open`。
计划数据：`phase === 'result' ? block.meta : block.args`。

**全局面板 + 侧栏入口**：

```js
const PANEL_ID = 'overdrive'

ctx.slots.inject('main', function* () {
  yield ctx.slots.register({
    name: 'main',
    key: PANEL_ID,
    locale: NS,
  }, CommandCenter)
})

ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
  name: 'sidebar.panellist',
  id: PANEL_ID,
  order: 100,
  label: () => ctx.locale.bind(NS)('panel'),
  locale: NS,
}, OverdriveIcon))

// 打开：ctx.layout.selectPanel(PANEL_ID)
// 全屏右栏：ctx.layout.openRightbar(true, true) / closeRightbar()
```

`main` 组件是 root 作用域，props 里有 `useSessions`、`useSessionStatus`。

**读投影**：

```js
// 全局面板：遍历所有会话的 overdrive 投影
const projections = useSessions((s) => s.projectionsBySession)
for (const [sid, snap] of Object.entries(projections)) {
  const value = snap?.values?.overdrive
  if (!value?.runs) continue
  for (const run of Object.values(value.runs)) { /* ... */ }
}

// 会话内组件：直接取当前会话
const value = useProjection('overdrive')
```

### 5.11 会话生命周期（恢复入口）

```js
ctx.on('session/created', (session) => {
  const state = ctx.sessionProjections.stateOf(session, 'overdrive')
  resumeActiveRuns(ctx, session, state)
})

// 插件加载时，对已经 live 的会话也做一遍
for (const session of ctx.sessions.list()) {
  const state = ctx.sessionProjections.stateOf(session, 'overdrive')
  resumeActiveRuns(ctx, session, state)
}
```

---

## 6. 数据模型

### 6.1 计划 schema（`lib/plan.js`）

```json
{
  "planVersion": 1,
  "goal": "审查插件改动并给出发布说明",
  "leader": {
    "role": "lead",
    "provider": "deepseek",
    "model": "deepseek-v4-pro",
    "reasoningEffort": "high"
  },
  "steps": [
    {
      "id": "review",
      "title": "审查改动",
      "role": "reviewer",
      "model": { "provider": "deepseek", "model": "deepseek-v4-pro" },
      "instruction": "审查以下改动，输出问题清单（问题、依据、影响）。",
      "inputs": [
        { "kind": "text", "ref": "diff", "description": "待审查改动" }
      ],
      "dependsOn": [],
      "outputs": [
        { "name": "issues.md", "mediaType": "text/markdown" }
      ],
      "tools": ["fs.read"],
      "writeScope": [],
      "maxTokens": 60000,
      "timeoutSec": 600,
      "retry": { "maxAttempts": 1, "onlyIfReadOnly": true }
    }
  ],
  "compute": {
    "mode": "standard",
    "maxAgents": 3,
    "maxConcurrency": 2,
    "maxTokens": 150000,
    "maxWallClockSec": 1800
  },
  "policy": {
    "allowedModels": [
      { "provider": "deepseek", "model": "deepseek-v4-pro" },
      { "provider": "deepseek", "model": "deepseek-flash" }
    ],
    "allowedTools": ["fs.read", "fs.write"],
    "workspace": "."
  },
  "completion": { "criteria": "发布说明包含所有已确认问题，并列出待解决项。" },
  "fallbacks": [
    { "forStep": "review", "provider": "deepseek", "model": "deepseek-flash" }
  ]
}
```

**校验规则（必须全部实现）**：

1. `planVersion === 1`；`goal` 非空 ≤ 2000 字符。
2. `steps` 1–`config.maxSteps` 个；`id` 唯一、小写 `[a-z0-9_-]`；`dependsOn` 只引用存在的 id；无环。
3. 必须**恰好有一个**最终步骤：没有其他步骤依赖它；它的 `role === 'lead'`。它的输出就是最终交付。
4. 除最终步骤外，每个步骤至少被一个步骤依赖（不允许悬空步骤）。
5. `leader` 与每个 `step.model` 必须在 `policy.allowedModels` 里。
6. `step.tools` ⊆ `policy.allowedTools`。
7. `writeScope` 里的路径必须相对、不得 `..`、不得绝对路径。
8. 人数：所有步骤 distinct `role` 数 ≤ `compute.maxAgents` 且 ≤ `config.maxAgents`。
9. `compute.maxConcurrency` ≤ `compute.maxAgents` ≤ `config.maxAgents`。
10. `compute.maxTokens` ≤ `config.defaultMaxTokens`；`steps[].maxTokens` 之和 ≤ `compute.maxTokens`。
11. `compute.mode` ∈ `standard | extreme`；extreme 时计划里必须有至少一个 `role` 以 `review` 开头的步骤，否则拒绝。
12. `fallbacks` 的 `forStep` 必须存在；替补模型也必须在 `allowedModels` 里。

返回结构化的 `{ ok: true, plan }` 或 `{ ok: false, errors: string[] }`，不要抛给模型一堆英文堆栈。

### 6.2 RunState（`lib/state.js`）

```json
{
  "runId": "01J...",
  "sessionId": "sess_...",
  "createdAt": 1765000000000,
  "updatedAt": 1765000000000,
  "status": "AWAITING_APPROVAL",
  "mode": "standard",
  "plan": { },
  "revision": 1,
  "planHash": "sha256:...",
  "approval": null,
  "steps": {
    "review": {
      "id": "review",
      "status": "PENDING",
      "attempts": 0,
      "dispatchId": null,
      "agentId": null,
      "startedAt": null,
      "settledAt": null,
      "outputs": [],
      "usage": null,
      "error": null
    }
  },
  "artifacts": {},
  "compute": {
    "intended": { "steps": 2, "reviews": 0, "maxTokens": 150000 },
    "actual": { "dispatches": 0, "tokensIn": 0, "tokensOut": 0 }
  },
  "delivery": null,
  "error": null
}
```

**状态机**（步骤级）：

```
PENDING → READY → DISPATCHED → SETTLED → REVIEWED → DONE
                    │             │
                    ▼             ▼
                FAILED        NEEDS_ATTENTION
```

- `PENDING`：依赖未完成。
- `READY`：依赖全完成，等待调度。
- `DISPATCHED`：已 `startActivation`，有 `dispatchId/agentId`。
- `SETTLED`：收到结果并通过输出校验。
- `REVIEWED`：主管/独立评审通过。
- `DONE`：可以给下游使用。
- `FAILED`：不可恢复失败。
- `NEEDS_ATTENTION`：结果未知/模型不可用/冲突，等用户。

**Run 级状态**：`AWAITING_APPROVAL → QUEUED → RUNNING → REVIEWING → INTEGRATING → COMPLETED`，异常 `PAUSED | NEEDS_ATTENTION | FAILED | CANCELLED`。

### 6.3 事件

只用一个投影事件，携带**完整 RunState**：

```js
appendPluginRecord(session, 'plugin:overdrive/run', { run: nextRunState })
```

**每次状态变化都写一次完整快照**。不要发 delta，不要让投影做增量合并。RunState 里只放摘要和产物引用，不要放整篇产物正文。

### 6.4 投影

Key：`overdrive`。
State：`{ runs: { [runId]: RunState } }`。
`apply` 只认 `plugin:overdrive/run`，用 `event.data.run` 覆盖 `state.runs[runId]`；其他事件返回原 state 引用。

### 6.5 产物

```
<workspace>/.dsh-overdrive/runs/<runId>/
  artifacts/<stepId>/<name>
  delivery/<name>
```

- 路径必须 `path.resolve` 后仍在 run 目录内（防 `..`）。
- 原子写：写 `<file>.tmp` → `rename`。
- 每个产物记录 `{ artifactId, path (相对 workspace), sha256, bytes, mediaType }`。
- 小于 `artifactInlineBytes` 的文本可以同时内联在 RunState 的 `step.outputs[].inline`；大产物只给路径。

---

## 7. M0：验证（先做，go/no-go）

**目标**：在写业务前，证明关键接缝真的能用。做一个 `lib/probes.js`，配置 `probes: true` 时才注册 4 个临时工具：

| 工具 | 作用 | 通过标准 |
| --- | --- | --- |
| `overdrive_probe_record` | 用 `appendPluginRecord` 写一条 `plugin:overdrive/run`，payload 是假的 RunState | 工具返回 `{ok:true, seq}` |
| `overdrive_probe_projection` | 读 `ctx.sessionProjections.stateOf(session, 'overdrive')` | 重启 DSH 后仍能读到刚才那条假 run；证明记录 + 投影都持久 |
| `overdrive_probe_subagent` | 用 `ctx.subagents.startActivation` 起一个 `deepseek-flash` 子代理，问“回复 OK” | 返回 `OK`，`stopReason: 'completed'`；`provider/model` 正确 |
| `overdrive_probe_job` | `ctx.jobs.start` 起一个 5 秒任务，`updateProgress` | 返回 jobId；任务列表能看到；5 秒后 `completed` |

**M0 执行顺序**：

1. 按第 4 节把骨架装进 **Web**，确认插件 loaded。
2. 打开 `probes: true`，重启，调用 4 个 probe 工具（用 `deepseek-flash`，提示词短）。
3. 重启 DSH，再调 `overdrive_probe_projection` / `overdrive_probe_record`，确认恢复。
4. 在 **Desktop** 重复 1–3（安装方式见 14.1）。
5. 把结果写进 `M0.md`：`PASS/FAIL`、命令、报错、你查到的替代 API。

**任何一项 FAIL，先写 `BLOCKED.md` 并停。** 特别是：
- 如果 `loadDshSessionSync()` 在 Desktop 解析不到：依次检查 `process.argv[1]`、`process.execPath`、`process.resourcesPath/runtime/cli`；仍失败就写 `BLOCKED.md`。**不要**用 npm 装一份 `@deepseek-ai/dsh-session` 顶上——brand check 会拒。备选是插件自有 JSONL + 自定义 Remote namespace，但这是架构变更，必须等确认。
- 如果 `appendPluginRecord` 运行时报 brand check / private field：说明拿到了另一个模块实例；确认解析路径与宿主加载的是同一份（Web 用 `process.argv[1]`）。仍不行就 `BLOCKED.md`。
- 如果 `ctx.subagents.startActivation` 在 Desktop 的 Agent Teams profile 下拒绝 `agentOptions`：检查 `spawn` provider 的能力；如果被 Agent Teams 的 patch 禁用，改用 `fork` provider 或调整 profile。不要自己起子进程。
- 如果 `ctx.jobs.start` 报缺 controller：确认 `dsh-tool-jobs` 在该 profile 的配置里；没有就让用户装/开。

---

## 8. M1：计划与审批（2–3 天）

### 8.1 文件

`lib/ids.js`、`lib/plan.js`、`lib/hash.js`、`lib/state.js`、`lib/events.js`、`lib/store.js`、`lib/tools.js`、`lib/commands.js`。

### 8.2 任务

1. `ids.js`：`runId = 'od-' + crypto.randomUUID()`，`approvalId`、`dispatchId` 同理。不要用 `Date.now()` 做唯一性。
2. `plan.js`：按 6.1 实现 `validatePlan(plan, config, catalog)`，返回 `{ok, errors}`；通过后 `normalizePlan` 补齐默认值（`maxTokens`、`timeoutSec`、`retry`、`fallbacks`）。
3. `hash.js`：
   - `canonicalize(value)`：对象键排序、无空白、数字用 `JSON.stringify`、数组保序。
   - `hashPlan(plan) = 'sha256:' + createHash('sha256').update(canonicalize(plan)).digest('hex')`。
4. `state.js`：`createRunState(sessionId, plan)`；`transition(run, to, reason)`；`updateStep(run, stepId, patch)`。每次返回新对象（不原地改），方便写完整快照。
5. `events.js`：`writeRun(ctx, session, run)` → `appendPluginRecord(session, 'plugin:overdrive/run', { run })`；`readRuns(session)` → 用 projection `stateOf`。
6. `store.js`：注册 `overdrive` projection（5.4）。
7. `tools.js`：
   - `overdrive_plan`：接收 plan JSON；校验；生成 `runId`；写 `AWAITING_APPROVAL` 的 RunState；返回 `{ runId, planHash, plan }`；`presentationMeta` 返回同样内容。
   - `overdrive_start`：接收 `{runId, planHash}`；从投影找 run；校验 `hash(plan) === planHash` 且 `run.status === 'AWAITING_APPROVAL'`；调 `ctx.approval.request`；`allowed-once` 后写审批记录、状态 `QUEUED`、调用 `ctx.jobs.start`；返回 `{jobId, runId}`。
   - `overdrive_status`：接收 `{runId?}`；返回 RunState 摘要（Markdown）。
   - `overdrive_report`：返回最终交付文本（`run.delivery.summary` 或最终步骤产物）。
   - `overdrive_cancel`：写 `CANCELLED`，调 job kill（如果知道 jobId）。
8. `commands.js`：
   - `/overdrive approve <runId> <planHash>`：校验 hash；写 `approval` 记录（`decidedBy:'user'`）；状态 `QUEUED`；启动 job；返回成功文本。
   - `/overdrive reject <runId>`：状态 `CANCELLED`。
   - `/overdrive cancel <runId>`：同 cancel。
   - `/overdrive status <runId>`：返回摘要。
9. `systemPrompt.section`：加一段 `overdrive:policy`，告诉模型：
   - 用户提出多步骤/多模型任务时，先读模型目录，再调 `overdrive_plan`；
   - 计划必须包含最终 `lead` 步骤；
   - 不要自己 spawn 子代理代替 Overdrive；
   - 只有用户明确要求才用极致模式。

### 8.3 计划卡（Client）

`client.js` 注册 `tool.call.toolview` key `overdrive_plan`：
- `phase === 'result'` 时读 `block.meta`：`plan.goal`、`plan.leader`、`plan.steps`、`plan.compute`、`plan.completion`。
- 渲染：标题、主管模型、步骤树（用 `dependsOn` 缩进）、人数、预算、完成条件。
- 按钮：`批准` → `approve(runId, planHash)`；`拒绝` → `reject(runId)`；`打开 Command Center` → `open(runId)`。
- 批准后按钮禁用，显示“已提交”。

### 8.4 验收

- 模型能调 `overdrive_plan`，计划卡出现，数据完整。
- 点击批准：run 进入 `QUEUED`，job 启动；重复点击不重复启动。
- 篡改 `planHash` 后再批准：拒绝，状态 `NEEDS_ATTENTION`。
- 拒绝：状态 `CANCELLED`，不派发。
- 重启 DSH：计划卡和 RunState 还在（投影恢复）。

---

## 9. M2：调度与子代理（3–5 天）

### 9.1 文件

`lib/scheduler.js`、`lib/dispatch.js`、`lib/context.js`、`lib/policy.js`、`lib/util.js`。

### 9.2 任务

1. `scheduler.js`：
   - `executeRun({ctx, session, run, signal, job})`：返回 `Promise<JobOutcome>`。
   - 主循环：
     ```
     while (!signal.aborted) {
       ready = steps.filter(deps all DONE)
       start up to maxConcurrency
       await Promise.race(active)
       if all DONE → break
       if no active && no ready → FAILED (deadlock)
     }
     ```
   - 并发用 `Set<Promise>`，每个 `dispatchStep` 结算后从 Set 移除。
   - 每步结算后写 `plugin:overdrive/run` 快照。
   - 超时：`AbortSignal.timeout(step.timeoutSec*1000)` 与 run signal 用 `AbortSignal.any([...])`。
   - 取消：abort run signal；所有 `dispatchStep` 的 `signal` 会取消子代理；`finally` 里 `dispose()`。
2. `dispatch.js`：
   - `dispatchStep(ctx, {session, run, step, signal, job})`。
   - 取模型：`step.model`；如果模型不可用，按 `fallbacks` 找替补；替补也要在 `allowedModels` 里。
   - 组装 prompt：`context.js`。
   - 调 `ctx.subagents.startActivation`（5.5）。
   - 结果文本：`result.output` 里 `type === 'text'` 拼接。
   - 输出校验：步骤声明的每个 `outputs[].name` 必须在 `runDir/artifacts/<stepId>/` 下存在；不存在则把结果文本写进去（如果 `mediaType` 是文本）；仍不存在 → `OUTPUT_MISSING`。
   - 记录 usage：`result.usage` 如果有（检查 `SubagentResult` 是否有 usage；没有就从 session stats 取，取不到记 0）。
   - `finally { await activation.dispose() }`。
3. `context.js`：
   - `buildStepPrompt(run, step, artifactTexts)`：
     ```
     You are <role> in DSH Overdrive run <runId>.
     Goal: <run.plan.goal>
     Your step: <step.title>
     Instruction: <step.instruction>
     Inputs:
     - <description> (<path>)
       <content or "read the file at ...">
     Outputs: write exactly these files under <runDir>/artifacts/<stepId>/ ...
     Constraints: tools=<...>; writeScope=<...>; do not read other steps' outputs.
     When done, reply with a short summary (<= 500 chars).
     ```
   - 不包含：父会话历史、其他步骤对话、未列出的产物。
   - 每个 input 文本截断到 `maxInputChars`（默认 20000），截断时加 `[truncated]`。
4. `policy.js`：
   - `validatePlan` 的运行时复检：模型/工具/路径/预算。
   - `assertWithinRunDir(path, runDir)`。
   - `assertModelAllowed(step.model, run.plan.policy.allowedModels)`。
   - `assertToolAllowed(step.tools, run.plan.policy.allowedTools)`。
   - 可选（M4）：`ctx.on('tools/execute', ...)` 守卫写路径；不实现也能过 M2 验收，但要在 README 标注。
5. `util.js`：`writeFileAtomic`、`sha256File`、`sleep`、`extractText(result.output)`、`safeJoin`。

### 9.3 验收

用 `test/fake-subagent.mjs`（不烧模型）：
- 线性 2 步：A → B；A 的产物是 B 的输入；B 的 prompt 里**没有** A 的对话，只有 A 的产物。
- 并行 3 步：无依赖，`maxConcurrency=2`，实际同时最多 2 个。
- 依赖缺失/环：计划校验拒绝。
- 子代理 `stopReason: 'error'`：步骤 `FAILED`，run 继续按策略处理（有依赖的下游 `FAILED`）。
- 取消：run signal abort 后，所有 activation 被 dispose，run `CANCELLED`。

真模型烟测（`deepseek-flash`）：
- 2 步小任务：第一步写 3 条要点，第二步汇总成一句话；产物文件存在，内容正确。

---

## 10. M3：进度、运行卡、恢复基础（2–3 天）

### 10.1 任务

1. `overdrive_status` 返回结构化摘要 + Markdown 渲染：
   - 状态、当前阶段、`done/total`、每个步骤的状态/角色/模型/耗时/token。
2. `tool.call.toolview` key `overdrive_start`：
   - 读 `block.meta`（`{runId, jobId}`）或 `useProjection('overdrive')`。
   - 显示 job 状态、进度条、步骤列表、“打开 Command Center”。
3. 投影节流：每次步骤结算写快照；不要每 100ms 写。进度行走 `job.updateProgress`，不写会话记录。
4. **恢复基础**（M5 完整）：
   - `ctx.on('session/created', ...)` + 插件加载时遍历 live sessions。
   - 如果 run 是 `RUNNING/QUEUED` 且没有活跃 job：把 `DISPATCHED` 且无结果的步骤标 `NEEDS_ATTENTION`，其余 `PENDING/READY` 重新入队。
   - `DONE/SETTLED` 的步骤不重跑。
5. 交付：run 完成后写 `delivery`，`overdrive_report` 返回最终文本；运行卡显示“查看结果”。

### 10.2 验收

- 运行中刷新页面：运行卡从投影恢复，进度不丢。
- 关闭 DSH 再打开：run 状态还在；已 `DONE` 的步骤不重跑；`DISPATCHED` 的步骤标 `NEEDS_ATTENTION`（不盲目重试）。
- 完成：`overdrive_report` 返回最终交付；原会话能看到结果卡。

---

## 11. M4：Command Center（3–5 天）

### 11.1 任务

1. `client.js` 注册 `main` + `sidebar.panellist`（5.10）。
2. `CommandCenter`：
   - 左栏：run 列表（从 `useSessions` 的所有 `overdrive` 投影收集）。
   - 顶部：run 标题、状态、预算、暂停/取消。
   - 中栏：步骤 DAG/时间线、当前活动、异常。
   - 右栏：选中 Agent 面板（应用内窗口，不是 OS 窗口）。
   - 底部：计算账本、产物列表、日志。
3. `AgentWindow`：
   - 步骤任务、角色、模型、状态、开始/结束、token、公开输出（`step.outputs[].inline` 或产物路径）。
   - 不显示私有推理链；同一模型多角色时用角色名区分。
4. 过场：
   - 首次打开某 run 播 600–900ms 的 CSS 过渡；可跳过；`prefers-reduced-motion` 时禁用。
5. 计算账本：
   - `plan.compute` vs `run.compute.actual`；极致模式的额外评审步骤显示为“额外计算”。
6. 主题：
   - 只用 `--dsw-alias-*`、`--dsw-radius-*`、`--dsw-font-*`；不引入外部 UI 库。
7. 可访问性：Tab 顺序、Escape 关闭面板、焦点返回触发按钮。

### 11.2 验收

- 侧栏出现 Overdrive 入口；点击打开全屏面板。
- 能看到 run 列表、步骤、Agent 面板、计算账本。
- 关闭面板/刷新页面，run 继续（Host 侧 job）。
- 两个 run 可切换；每个 run 的 Agent 面板互不串。
- 键盘可达；过场可跳过。

---

## 12. M5：恢复、预算、极致模式、交付节点、测试（3–5 天）

### 12.1 恢复完整

- `session/created` + 插件加载时恢复。
- 三种情况：
  1. `SETTLED/DONE`：跳过，复用产物。
  2. `DISPATCHED` 且子代理仍 live：等待/重挂；超时 → `NEEDS_ATTENTION`。
  3. `DISPATCHED` 且结果未知：写 `attention-required`（RunState 的 `error.code = 'STEP_OUTCOME_UNKNOWN'`），提供选项 `verify-output | retry | cancel`；只读/幂等步骤可自动重试，有副作用步骤等用户。
- `/overdrive retry <runId> <stepId>` 命令：用户确认后重派发。

### 12.2 预算

- Run/step 的 `maxTokens`、`maxWallClockSec`、`maxAgents`、`maxConcurrency`。
- 超预算：abort signal，run `FAILED`，`error.code = 'BUDGET_EXCEEDED'`；写快照；UI 显示。
- 审批页显示估算区间（按模型目录 + `maxTokens`），实际用量进计算账本。

### 12.3 极致模式

- 计划校验要求 extreme 至少一个 `review-*` 步骤（6.1 规则 11）。
- 计算账本区分 `intended.reviews` 与 `actual.reviews`。
- 运行中升级：`/overdrive upgrade <runId>` → 生成新 revision（加 review 步骤）、重新审批；只改展示不触发。

### 12.4 交付节点

- 方案 A（推荐，简单）：`overdrive_report` 工具卡作为最终结果；run 完成后运行卡显示“查看结果”。
- 方案 B（更完整）：自定义 `ConversationNodeDefinition`，把 `plugin:overdrive/run` 的完成事件渲染成会话节点。参考 `@deepseek-ai/dsh-client-ui-workflow-run` 的 `workflow-definition` + `WorkflowRunPanel`，复制结构，`key: 'overdrive-run'`，`match` 只认 `plugin:overdrive/run` 且 `status === 'COMPLETED'`。
  - 节点以 `runId` 为 key，重复回放只渲染一次。
  - 不伪造 assistant 消息。

### 12.5 测试

- `test/verify.mjs`：fake ctx，覆盖 plan 校验、hash、状态机、投影 apply、审批幂等、命令解析。
- `test/fake-subagent.mjs`：假 `ctx.subagents`，覆盖 DAG/并发/失败/取消/恢复。
- `test/client-sim.mjs`：照抄 `C:/path/to/dsh-human-agent/test/client-sim.mjs` 的假 `window.__ModuleLoader__` + 假 React/服务，覆盖计划卡渲染、按钮回调、Command Center 空状态。
- 真机烟测：Web + Desktop 各跑一遍第 16 节验收清单，用 `deepseek-flash`。

### 12.6 打包与文档

- `README.md`：安装、配置、命令、限制、已知问题。
- `M0.md`：验证记录。
- `CHANGELOG.md`：v0.4.0。
- 版本锁：README 写明 `DSH 0.2.1-rc.2`；升级 DSH 先重跑 M0。

---

## 13. 测试策略（细节）

### 13.1 Host 单测（`test/verify.mjs`）

照 `dsh-human-agent/test/verify.mjs`：
- 构造 fake `ctx`：`tools.register` 收集定义、`commands.register` 收集、`sessionProjections.register` 收集、`sessions.list/get`、`agents.get`、`subagents.startActivation`、`llm.listProviders/listModels`、`approval.request`、`jobs.start`。
- 用 `node:test` 或简单的 `assert` + `console.log('ok - ...')`。
- 不加载真实 DSH。

### 13.2 假子代理（`test/fake-subagent.mjs`）

```js
export function makeFakeSubagents({ results }) {
  let n = 0
  return {
    async startActivation(spec) {
      const id = `child-${++n}`
      const result = results[spec.label] ?? { output: [{ type: 'text', text: 'ok' }], stopReason: 'completed' }
      return {
        childId: id,
        messageId: `msg-${n}`,
        result: Promise.resolve(result),
        dispose: async () => {},
      }
    },
  }
}
```
用它测：依赖顺序、并发上限、失败传播、取消、产物校验。

### 13.3 Client 模拟（`test/client-sim.mjs`）

照 human-agent：
- 假 `globalThis.window.__ModuleLoader__` 收集模块。
- 假 `localStorage`。
- 假 `ctx.slots.inject/register`、`ctx.locale.register/bind`、`ctx.remote.commands.execute`、`ctx.layout.selectPanel`。
- 用 `react-dom/server` 或假 React 渲染组件，断言计划卡文本/按钮存在。

### 13.4 真机烟测

Web：
```sh
dsh plugin --profile web add C:/path/to/dsh-overdrive
dsh --profile web
```
Desktop：
- 插件页安装本地包，或改 `profiles/desktop/package.json`，重启。
- 用 `deepseek-flash`，任务提示：“用 Overdrive 做一个两步小任务：第一步写 3 条要点，第二步汇总成一句话。先出计划，等我批准。”

---

## 14. 安装与发布

### 14.1 Desktop

Desktop profile 由 Electron 独占，CLI 的 `dsh plugin --profile desktop` 会被拒绝。两种方式：

**A. 插件页（推荐给用户）**
- 打开 Settings → Plugins → 安装本地包 → 选 `C:/path/to/dsh-overdrive` → 重启。

**B. 手工改 profile**
- 先在 `C:/path/to/dsh-overdrive` 跑 `npm install`（装 `zod`；`link:` 不会替你装依赖）。
- 编辑 `~/.dsh/profiles/desktop/package.json`：
  - `dependencies` 加 `"dsh-overdrive": "link:C:/path/to/dsh-overdrive"`
  - `dsh.profile.bundles` 加 `"dsh-overdrive"`
- 重启 Desktop。
- 注意：这是用户的 profile，改前备份；改完让用户确认。

### 14.2 Web

```sh
dsh plugin --profile web add C:/path/to/dsh-overdrive
dsh --profile web
```

### 14.3 卸载

```sh
dsh plugin --profile web remove dsh-overdrive
```
Desktop：插件页卸载，或从 profile 的 `dependencies`/`bundles` 移除。

### 14.4 版本

- 插件版本 `0.4.0`。
- 锁 DSH `0.2.1-rc.2`；`README` 写明兼容范围。
- 每次 DSH 升级：重跑 M0；`appendPluginRecord`/projection/subagent 是实验 API，优先检查。

---

## 15. 故障排查

| 现象 | 先查 | 处理 |
| --- | --- | --- |
| 插件不在列表 | `dsh plugin --profile web list`；profile `bundles` | 确认包名/路径；Desktop 用插件页 |
| 日志无 `[dsh-overdrive] loaded` | `cordis.patch.yml` 的 `name` 是否等于包名 | 本地包用 `link:`；文件用绝对路径 |
| 工具不可见 | `inject` 是否包含 `tools`；工具名是否被 scope 限制 | 看 `ctx.tools.register` 返回值；用 `/tools` 或日志 |
| `ctx.approval.request` 抛 “no turn” | 调用点是否在工具 `execute` 里 | 移到工具执行内；命令路径直接用命令本身作为用户动作 |
| 子代理 `UNAUTHORIZED` | `request.parent` 是否是 live Agent | 用 `ctx.agents.get(sessionId)` 或 `exec.agent` |
| `agentOptions` 被拒 | provider 是否声明 `agentOptions` | 用 `spawn`；检查 Agent Teams 是否禁用了工具（不影响服务） |
| 投影为空 | `ctx.sessionProjections.register` 是否在 `inject` 后执行 | `inject: ['sessionProjections']`；看 `stateOf` |
| 重启后计划卡没了 | 记录是否写进 session；是否用 `appendPluginRecord` | 不要写 `state.json` 当唯一源 |
| 客户端空白 | `client.js` 是否 `window.__ModuleLoader__.load`；`id` 是否等于包名 | 看浏览器控制台；对比 human-agent |
| `ctx.jobs.start` 报缺 controller | profile 是否有 `dsh-tool-jobs` | Web 已确认；Desktop 检查 base |
| Windows 路径/中文乱码 | 文件是否 UTF-8；路径是否 `/` | 统一 UTF-8；`path` 处理；不要用 bat 中转 |
| 插件装不上 | `engines.dsh` 范围、peer 依赖 | 放宽/声明兼容；看 pnpm 日志 |

---

## 16. 最终验收清单

- [ ] Web 和 Desktop 都能加载插件，日志有 `[dsh-overdrive] loaded` / `client loaded`。
- [ ] `overdrive_plan` 生成计划卡；计划含主管、成员、步骤、依赖、预算、完成条件。
- [ ] 审批前，工作子代理派发数为 0。
- [ ] 一次批准后，所有获批步骤完成；重复点击不重复启动。
- [ ] 计划 hash 被篡改时拒绝启动。
- [ ] 简单任务 1 个 Agent；复核任务 ≥3 个 Agent；Debug 视图能看每次派发的 prompt，确认不含父会话历史。
- [ ] 每个步骤可指定不同 provider/model；模型目录来自 `ctx.llm.listModels`。
- [ ] 子代理失败/超时/结果未知时，状态正确，不盲目重试。
- [ ] 每一步结算后写 `plugin:overdrive/run`；投影可见。
- [ ] 运行中刷新页面，Command Center 恢复；关闭 DSH 再打开，已完成步骤复用。
- [ ] 极致模式记录额外评审调用；计算账本显示计划 vs 实际。
- [ ] 关闭界面，run 继续；结果只出现一次。
- [ ] 会话 A 启动、切到 B，交付仍归 A。
- [ ] 超预算停止并显示 `BUDGET_EXCEEDED`；计划外工具/模型被拒绝。
- [ ] `npm test` 全绿；真机 Web/Desktop 各一遍小任务。

---

## 17. 参考文件索引（先读，再写）

| 用途 | 路径 |
| --- | --- |
| 双面插件骨架 | `C:/path/to/dsh-human-agent/index.js`、`client.js`、`package.json`、`cordis.patch.yml` |
| 客户端模拟测试 | `C:/path/to/dsh-human-agent/test/client-sim.mjs` |
| Host fake ctx 测试 | `C:/path/to/dsh-human-agent/test/verify.mjs` |
| 投影参考 | `.../node_modules/@deepseek-ai/dsh-experimental-agent-team/lib/types/projection.d.ts`（或其源码 README） |
| 工具卡参考 | `.../node_modules/@deepseek-ai/dsh-client-ui-cordis/lib/client.js` 的 `tool.call.toolview` 注册 |
| 全局面板参考 | `.../node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js` 的 `main` + `sidebar.panellist` |
| 会话节点参考 | `.../node_modules/@deepseek-ai/dsh-client-ui-workflow-run/` 的 `workflow-definition` + `WorkflowRunPanel` |
| 工具定义类型 | `.../node_modules/@deepseek-ai/dsh-tools/lib/types/index.d.ts` |
| 子代理类型 | `.../node_modules/@deepseek-ai/dsh-subagent/lib/types/types.d.ts` |
| 会话/投影类型 | `.../node_modules/@deepseek-ai/dsh-session/lib/types/`、`dsh-session-projection/lib/types/` |
| 审批类型 | `.../node_modules/@deepseek-ai/dsh-user-approval/lib/types/index.d.ts` |
| 任务类型 | `.../node_modules/@deepseek-ai/dsh-jobs/lib/types/types.d.ts` |
| 命令注册 | `.../node_modules/@deepseek-ai/dsh-commands/README.zh.md` |
| 布局/槽位 | `.../node_modules/@deepseek-ai/dsh-client-ui-layout/lib/types/client/service.d.ts`、`dsh-client-ui-tool/lib/types/client/contract/slots.d.ts` |

---

## 18. 交付顺序（不要乱）

```
M0 验证 → BLOCKED.md（如果失败）
M1 计划/审批/计划卡
M2 调度/子代理/产物
M3 状态/运行卡/恢复基础
M4 Command Center
M5 恢复完整/预算/极致/交付节点/测试/打包
```

**M1 没跑通，不要碰 M2；M2 没跑通，不要碰 UI。** 每完成一个 M，更新 `M0.md`/`README.md`，跑一次 `npm test` 和一次真机烟测。

---

## 19. 最后一句

这不是一个小插件，是 6–8 周的全量工程。**先让骨架加载，再让一个步骤跑通，再让多步骤跑通，最后才是好看的 UI。** 遇到 API 不符，停下来问，不要猜。猜出来的 `ctx.session.append` 会让整个项目在第三周推倒重来。
