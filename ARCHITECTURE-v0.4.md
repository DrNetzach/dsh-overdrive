# DSH Overdrive · 技术架构 v0.4

**版本** 0.4 ｜ **日期** 2026-12-06 ｜ **状态** 评审稿 ｜ **取代** Architecture v0.3

产品需求沿用 `REQUIREMENTS.md` v0.2；本文重写技术架构，并在第 16 节修订验收标准。v0.3 的「三进程 + 独立 Runtime + SQLite Event Store」不采纳。

---

## 0. 变更摘要

| v0.3 | v0.4 | 原因 |
| --- | --- | --- |
| DSH Host + Overdrive Supervisor + Overdrive Runtime 三进程 | 单个 DSH 双面插件（Host + Client） | DSH 插件在 Host 进程内运行；三进程会绕开 `ctx.agents`、`ctx.subagent`、`ctx.sessions`、`ctx.llm`，等于重写一套运行时 |
| Named Pipe / Unix Domain Socket | 不需要；进程内服务调用 | IPC 消息格式是 v0.3 最不确定的部分，v0.4 直接消除 |
| 自建 SQLite Event Store + 检查点 | 会话 log-only 事件 + Session Projection + 现有 checkpoint 策略 | 避免双事实源；复用 DSH 已发货的崩溃恢复语义 |
| 自建 LLM Gateway | `ctx.llm` + 模型目录 | 已支持 DeepSeek、pi-ai 多提供商与 `listModels` |
| 自建 Agent Manager | `ctx.agents` + `ctx.subagent` | 已支持子代理、逐子代理模型覆盖、冷恢复与 continuation |
| 自建 Context Broker | 步骤输入引用 + 运行产物目录 | 更简单、可审计，隔离性可测试 |
| Runtime Supervisor 拉起 Runtime | DSH Host 管插件生命周期；后台任务用 `ctx.jobs` | 生命周期归 DSH，插件不监督宿主 |
| 状态机含 `MERGING` | 改为 `INTEGRATING` | v0.4 共享工作区，没有 VCS merge 语义；`INTEGRATING` 指主管汇总产物 |

---

## 1. 产品目标与非目标

### 1.1 目标

1. 用户在 DSH 的 DeepSeek 对话里交代任务；接单模型读取当前可用模型目录，推荐本次主管与团队，生成整份计划。
2. 用户在计划卡上看到主管、成员、步骤、依赖、计算量和完成条件，一次批准后启动。
3. 本地后台静默执行；用户可留在聊天，也可打开全屏 Command Center 观察每个 Agent。
4. 每个工作 Agent 使用独立上下文，只接收本步骤指令和显式输入。
5. 中断后从最近可验证的进度恢复，不重复已完成步骤。
6. 任务结束后，结果以一条会话节点回到发起任务的原对话，只出现一次。
7. 极致模式明确增加哪些计算，并在任务记录中展示实际执行情况。

### 1.2 非目标（v0.4）

- 不做通用工作流编辑器；计划由模型生成，用户只做批准/拒绝/换主管/调整步骤。
- 不做跨机器或远程 Agent 运行时；v0.4 只在本机 DSH 进程内运行。
- 不做操作系统级多窗口；「每个模型一个窗口」指应用内面板。
- 不替代 DSH 自带的 subagent、Agent Teams、workflow 工具；Overdrive 是它们之上的计划与审批层。
- 不在 DSH 退出后继续执行（已定，见第 19 节）。

---

## 2. 设计原则

1. **借力优先。** 运行时、子代理、模型网关、持久化、工具权限全部使用 DSH 现有服务；Overdrive 只写 DSH 没有的部分。
2. **会话日志是唯一事实源。** 计划、审批、派发、产物、计算账本都写成会话事件；内存状态可随时从日志重建。
3. **计划先审批，执行可恢复。** 审批绑定计划版本与 hash；派发前校验；恢复从日志与子代理会话对账。
4. **每一步一个干净上下文。** 工作 Agent 默认 `spawn`（全新上下文），不继承父会话历史；输入由步骤显式列出。
5. **展示与计算分离。** 计算模式是计划属性；打开/关闭界面只改变展示，不改变已批准的计算。
6. **失败显式，不静默重试。** 结果未知的步骤标记待处理，按幂等性决定是否重试；有副作用的步骤不盲目重跑。

---

## 3. 总体架构

### 3.1 部署视图

```
┌──────────────────────────────────────────────┐
│ DSH Host 进程                                 │
│                                              │
│  ┌────────────────┐   ┌───────────────────┐  │
│  │ Overdrive Host │   │ DSH 现有服务       │  │
│  │  (Cordis 插件) │──▶│ agents / subagent  │  │
│  │                │   │ sessions / llm     │  │
│  │                │   │ jobs / tools       │  │
│  └───────┬────────┘   └───────────────────┘  │
│          │ Session 事件 / Projection          │
│  ┌───────▼────────┐                          │
│  │ DSH Web Client │                          │
│  │ Overdrive UI   │                          │
│  └────────────────┘                          │
└──────────────────────────────────────────────┘
```

- 一个 npm 包，双面入口：Host 入口（Cordis 插件）与 Client 入口（浏览器 bundle）。
- 通过 profile 安装：`dsh plugin --profile <name> add <package>`。
- 不新增常驻进程；不新增本地端口；不新增本地管道。
- 运行中的任务由 Host 服务持有，经 `ctx.jobs` 注册为后台任务；关闭界面不影响执行。

### 3.2 运行时视图

```
用户消息
  │
  ▼
[Planner 工具] ──▶ PlanService.draft() ──▶ 计划卡（Conversation Node）
  │                                              │
  │                                    用户批准 / 拒绝 / 调整
  │                                              │
  ▼                                              ▼
ApprovalService.bind() ──▶ run 进入 QUEUED ──▶ Scheduler
                                                  │
                          ┌───────────────────────┼───────────────────────┐
                          ▼                       ▼                       ▼
                    Dispatcher              Dispatcher              Dispatcher
                    (step A)                (step B)                (step C)
                          │                       │                       │
                          ▼                       ▼                       ▼
                   子代理会话 A            子代理会话 B            子代理会话 C
                          │                       │                       │
                          └───────────┬───────────┴───────────┬───────────┘
                                      ▼                       ▼
                              步骤产物 / 事件            ComputeLedger
                                      │
                                      ▼
                              Review / Integrate
                                      │
                                      ▼
                              Delivery Node（原会话）
```

### 3.3 模块图

**Host 侧**

| 模块 | 职责 |
| --- | --- |
| `OverdriveService` | 插件入口；run 注册表；Remote namespace；生命周期 |
| `PlanService` | 计划草稿、schema 校验、规范化、hash、版本 |
| `ApprovalService` | 审批绑定、幂等、hash 校验、拒绝/调整 |
| `Scheduler` | DAG、就绪集合、并发、重试、取消 |
| `Dispatcher` | 通过 `ctx.subagent.startActivation` 派发；模型选项；超时 |
| `ContextBroker` | 步骤提示词组装、输入引用、产物目录、token 预算 |
| `PolicyEngine` | 模型/工具/路径/预算范围校验 |
| `RecoveryService` | 日志回放、子代理会话对账、未知结果处理 |
| `DeliveryService` | 最终结果节点、幂等交付 |
| `ComputeLedger` | 计划计算量 vs 实际调用记录 |
| `EventStore` | 会话 log-only 事件追加与读取 |
| `Projection` | 从事件派生 UI 状态 |

**Client 侧**

| 模块 | 职责 |
| --- | --- |
| `PlanCard` | 会话内计划卡：主管、成员、步骤、计算、批准/拒绝/调整 |
| `RunNode` | 会话内运行节点：状态、步骤、Agent、打开 Command Center |
| `CommandCenter` | 全屏总览：阶段、Agent、时间线、计算账本、产物 |
| `AgentWindow` | 单个 Agent 的步骤说明、公开进度、输出、异常、用量 |
| `ComputeLedgerView` | 计划计算 vs 实际调用 |
| `Settings` | 默认人数、并发、预算、保留期 |
| `locales` / `styles` | 文案与主题 token |

---

## 4. 核心对象

| 对象 | 定义 | 标识 |
| --- | --- | --- |
| **Run** | 一项用户委托的完整执行 | `runId`（ULID） |
| **Task** | 计划中的一个步骤 | `taskId`（计划内唯一字符串） |
| **Dispatch** | 某次实际派发；同一步骤可有多次尝试 | `dispatchId`（ULID），带 `attempt` |
| **Agent** | 参与角色；一个 Agent 对应一个子会话 | `agentId` = 子会话 id |
| **Message** | 协作消息：主管追问、工作 Agent 澄清、评审冲突记录 | `messageId` |
| **Decision Gate** | 必须作出决定才能继续的节点 | `gateId` |
| **Artifact** | 步骤产物；内联文本或工作区文件 | `artifactId` |
| **Plan Revision** | 计划的一次版本 | `revision`（整数） |
| **Approval** | 一次批准动作 | `approvalId`（ULID） |

v0.4 的协作以「产物交接」为主，`Message` 只用于三类场景：

1. 主管对工作 Agent 的追加指令（continuation）；
2. 工作 Agent 向主管提出澄清问题（结构化问题，不是自由聊天）；
3. 评审冲突记录（主管取舍依据）。

不开放工作 Agent 之间的自由群聊，避免上下文膨胀与责任不清。

---

## 5. 执行协议

### 5.1 状态机

```
DRAFT → PLANNING → AWAITING_APPROVAL → QUEUED → RUNNING
                                                  │
                                    ┌─────────────┼─────────────┐
                                    ▼             ▼             ▼
                                REVIEWING     INTEGRATING    PAUSED
                                    │             │             │
                                    └──────┬──────┘             │
                                           ▼                    │
                                       COMPLETED ◀──────────────┘
```

异常终态：`FAILED`、`CANCELLED`、`NEEDS_ATTENTION`（可恢复的等待态，不是终态）。

| 状态 | 含义 | 允许的下一步 |
| --- | --- | --- |
| `DRAFT` | 用户刚提出任务，计划未生成 | `PLANNING`、`CANCELLED` |
| `PLANNING` | Planner 正在生成计划 | `AWAITING_APPROVAL`、`FAILED`、`CANCELLED` |
| `AWAITING_APPROVAL` | 计划卡已展示，等待用户 | `QUEUED`（批准）、`PLANNING`（调整）、`CANCELLED`（拒绝） |
| `QUEUED` | 已批准，等待调度 | `RUNNING`、`CANCELLED` |
| `RUNNING` | 至少一个步骤在派发/执行 | `REVIEWING`、`INTEGRATING`、`PAUSED`、`FAILED`、`CANCELLED`、`NEEDS_ATTENTION` |
| `REVIEWING` | 主管或独立评审在检查产物 | `RUNNING`（需返工）、`INTEGRATING`、`PAUSED`、`FAILED` |
| `INTEGRATING` | 主管汇总最终交付 | `COMPLETED`、`FAILED`、`NEEDS_ATTENTION` |
| `PAUSED` | 用户暂停或预算/策略暂停 | `RUNNING`、`CANCELLED` |
| `NEEDS_ATTENTION` | 结果未知、模型不可用、冲突待裁决 | `RUNNING`（用户处理后）、`CANCELLED`、`FAILED` |
| `COMPLETED` | 最终结果已交付 | — |
| `FAILED` | 不可恢复失败 | — |
| `CANCELLED` | 用户取消或计划被拒 | — |

### 5.2 计划 schema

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
        { "kind": "text", "ref": "用户提供的 diff", "description": "待审查改动" }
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
    },
    {
      "id": "release-notes",
      "title": "撰写发布说明",
      "role": "writer",
      "model": { "provider": "deepseek", "model": "deepseek-flash" },
      "instruction": "基于已确认的问题清单撰写发布说明。",
      "inputs": [
        { "kind": "artifact", "ref": "review/issues.md", "description": "已确认的问题清单" }
      ],
      "dependsOn": ["review"],
      "outputs": [
        { "name": "release-notes.md", "mediaType": "text/markdown" }
      ],
      "tools": ["fs.read", "fs.write"],
      "writeScope": ["release-notes.md"],
      "maxTokens": 40000,
      "timeoutSec": 600,
      "retry": { "maxAttempts": 0 }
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
  "completion": {
    "criteria": "发布说明包含所有已确认问题，并列出待解决问题。"
  },
  "fallbacks": [
    { "forStep": "review", "provider": "deepseek", "model": "deepseek-flash" }
  ]
}
```

### 5.3 计划 hash 与审批绑定

**规范化 JSON**：UTF-8；对象键按字典序；无多余空白；数字用 JSON 规范形式；数组保持顺序。对规范化字符串做 SHA-256，得到 `planHash`。

**审批记录**：

```json
{
  "runId": "01J...",
  "revision": 3,
  "planHash": "sha256:...",
  "approvalId": "01J...",
  "decision": "approved",
  "decidedAt": "2026-12-06T10:00:00Z",
  "decidedBy": "user"
}
```

规则：

1. 批准动作绑定 `runId + revision + planHash`。
2. 同一 `approvalId` 重复提交只启动一次；Host 返回已有 run 状态。
3. 计划任何改动都递增 `revision` 并重新计算 hash；旧批准失效。
4. 派发前校验：当前计划 hash 必须等于批准记录中的 hash，否则拒绝派发并进入 `NEEDS_ATTENTION`。
5. 拒绝后停止派发，状态 `CANCELLED`。

### 5.4 步骤生命周期

1. **就绪**：所有 `dependsOn` 已完成，且输出校验通过。
2. **派发**：`Dispatcher` 调用 `ctx.subagent.startActivation`，记录 `dispatch-start`。
3. **执行**：子代理在独立上下文中工作；Host 只订阅生命周期事件与结果，不读取其私有推理。
4. **结算**：收到 `result` 后校验声明的输出；写 `dispatch-settled`。
5. **评审**：主管（标准模式）或独立评审（极致模式）检查产物；通过则完成，返工则重新派发（最多一次，按计划配置）。
6. **集成**：主管汇总所有产物，生成最终交付；写 `delivery`。

### 5.5 恢复

恢复分四级：

| 情况 | 处理 |
| --- | --- |
| `dispatch-settled` 存在且产物可读 | 直接复用，不重跑 |
| `dispatch-start` 存在、无结算，子会话已完成 | 从子会话结果恢复，补写 `dispatch-settled` |
| `dispatch-start` 存在、子会话仍在运行 | 重新挂接等待；超时则进入 `NEEDS_ATTENTION` |
| `dispatch-start` 存在、结果未知 | 写 `attention-required`，按 `TOOL_OUTCOME_UNKNOWN` 语义处理；只读/幂等步骤可重试，有副作用步骤需用户确认 |

恢复入口：

- **会话打开时**：Host 插件按 session id 回放事件，重建 run 状态；未完成 run 自动继续。
- **Host 启动时（v1）**：扫描活跃会话中的未完成 run；v0.4 先做「会话打开时恢复」，Host 启动扫描列为增强项。

### 5.6 交付

- 最终结果写成一条 `delivery-recorded` 事件，并渲染为会话内的 `overdrive.run` Conversation Node。
- 节点以 `runId` 为 key，重复回放只渲染一次。
- 不在原会话伪造 assistant 消息；节点是持久记录，不进入模型上下文。
- 用户在会话 A 启动任务、切到会话 B，交付仍归入 A。

---

## 6. 数据模型

### 6.1 会话事件

全部为 log-only、`ignorable: true` 的持久记录；不进入模型可见 surface；resume/fork 时随日志保留。

| 事件 | 关键字段 |
| --- | --- |
| `overdrive/run-created` | `runId, sessionId, createdAt, mode, config` |
| `overdrive/plan-drafted` | `runId, revision, planHash, plan` |
| `overdrive/plan-revised` | `runId, revision, planHash, plan, reason` |
| `overdrive/approval-recorded` | `runId, revision, planHash, approvalId, decision, decidedAt` |
| `overdrive/state-changed` | `runId, from, to, reason?` |
| `overdrive/dispatch-started` | `runId, taskId, dispatchId, attempt, agentId, role, provider, model, inputRefs` |
| `overdrive/dispatch-settled` | `runId, taskId, dispatchId, status, outputRefs, usage, error?` |
| `overdrive/artifact-recorded` | `runId, artifactId, path, sha256, bytes, mediaType` |
| `overdrive/compute-recorded` | `runId, phase, kind, calls, tokensIn, tokensOut, reason` |
| `overdrive/attention-required` | `runId, taskId?, code, detail, options` |
| `overdrive/delivery-recorded` | `runId, nodeId, summaryRef, deliveredAt` |
| `overdrive/run-finished` | `runId, status, summary` |

### 6.2 投影

- `Projection` 只从事件派生，不做副作用；同一事件序列必须得到同一视图。
- 客户端通过 `dsh-session-projection` 读取每个 Session 的 `overdrive` 投影。
- 重连策略：先读取完整投影基线，再订阅增量帧；不依赖单向通知回放。
- 投影包含：run 摘要、状态、计划、步骤状态、Agent 列表、计算账本、待处理项。

### 6.3 产物

- 运行目录：`<workspace>/.dsh-overdrive/runs/<runId>/`。
- `artifacts/` 存步骤输出；`manifest.json` 存元数据；`delivery/` 存最终交付。
- 小于 `artifactInlineBytes`（默认 16 KiB）的输出可内联在事件里；更大的写文件并记录 hash。
- 引用格式：`run://<runId>/artifacts/<name>`；解析时校验 hash，防止运行中被改写。
- 保留期：默认 30 天；`retentionDays: 0` 表示不自动清理。

---

## 7. 上下文与产物交接

### 7.1 步骤提示词

每个步骤的提示词由 `ContextBroker` 组装，只包含：

1. 运行目标（全局，来自已批准计划）；
2. 本步骤的角色、指令、完成条件；
3. 显式输入引用（文本或产物）；
4. 输出要求与写入范围；
5. 工具与安全约束。

不包含：父会话历史、其他步骤的私有上下文、未列出的产物、其他 Agent 的对话。

### 7.2 隔离性验收

在 Command Center 的 Debug 视图里，可查看每次派发的最终提示词（凭据已脱敏）。验收检查：

- 提示词不包含父会话的消息历史；
- 只包含本步骤声明的输入；
- 系统提示词与工具 schema 除外（它们由 DSH 运行时注入，属于平台基线）。

### 7.3 产物交接

- 上游步骤的输出是下游步骤的输入；`dependsOn` 只表达执行顺序，输入仍需显式列出。
- 评审步骤的输入是「被评审产物 + 评审标准」；撰写步骤的输入是「已确认问题清单 + 写作要求」。
- 主管汇总时，输入是所有已完成步骤的产物与冲突记录。

---

## 8. 计算模式

### 8.1 标准模式

- 每个步骤一次派发；主管做一次评审；冲突时最多一次返工。
- 记录实际派发次数、token 用量、耗时。

### 8.2 极致模式

在标准模式基础上，计划必须明确指出额外计算：

- 关键步骤增加一路独立评审（不同模型优先）；
- 主管比较两路结论，记录取舍；
- 可选的第三路候选比较（按计划配置，默认关闭）。

极致模式的额外调用写入 `compute-recorded`，Command Center 的「计算账本」显示：

| 项 | 计划 | 实际 |
| --- | --- | --- |
| 工作步骤 | 4 | 4 |
| 独立评审 | 2 | 2 |
| 返工 | 0–1 | 0 |
| token 上限 | 150k | 118k |

### 8.3 运行中升级

- 用户在全屏界面请求升级计算时，Host 先展示新增工作量与费用估算，生成计划新版本，重新审批。
- 只打开/关闭界面不触发任何计算变化。

---

## 9. UI 设计

### 9.1 会话内计划卡

- 触发：Planner 工具返回计划后，以 Conversation Node 展示。
- 内容：目标、主管（模型/理由）、成员与分工、步骤 DAG、依赖、计算模式与预算、完成条件、预计费用区间。
- 操作：批准、拒绝、换主管、调整步骤（进入 PLANNING 重新生成）、查看原始 JSON。
- 批准按钮在提交后禁用；Host 幂等。

### 9.2 会话内运行节点

- 状态、当前阶段、步骤进度、Agent 数、计算用量。
- 「打开 Command Center」入口。
- 完成后展示最终交付摘要与产物链接。

### 9.3 Command Center

- 注册为全局 `main` 面板（`ctx.layout.selectPanel('overdrive')`），占据主内容区；也可用全屏右侧栏承载单 run 视图。
- 布局：
  - 顶部：run 标题、状态、预算、暂停/取消。
  - 左栏：阶段与步骤 DAG、成员 roster。
  - 中栏：总览时间线、当前活动、异常。
  - 右栏：选中 Agent 的面板（应用内窗口）。
  - 底部：计算账本、产物、日志。
- 每个参与模型一个可打开的 Agent 面板（应用内窗口）；同一模型承担多个角色时用角色名区分。
- Agent 面板只展示：步骤任务、可公开进度、输出、异常、token 用量；不展示私有推理链。

### 9.4 过场与可访问性

- 首次进入 Command Center 播放 600–900ms 过场（缩放/淡入），可跳过；`prefers-reduced-motion` 时禁用。
- 键盘可达：Tab 顺序、Escape 关闭面板、焦点返回触发按钮。
- 关闭界面或刷新页面不影响 Host 侧执行；重新打开从投影基线恢复。

### 9.5 重连

- 客户端先拉取投影基线，再订阅增量。
- 单向通知是 best-effort；需要可靠恢复的状态由投影基线提供。
- 晚启用插件后，刷新页面以接收投影（参考 Agent Teams UI 的已知限制）。

---

## 10. 权限、安全与预算

### 10.1 审批范围

每版计划记录：

- 主管与工作 Agent 的角色、模型、步骤与依赖；
- 允许使用的模型列表与替补；
- 允许的工具与写入范围；
- 计算模式、人数、并发、token/时间上限；
- 完成条件。

派发前由 `PolicyEngine` 校验；超出范围的动作需要新版本与新批准。

### 10.2 工具权限

- 工作 Agent 通过 `agentPreset` 获得受限工具集（如 `overdrive-reader`、`overdrive-writer`）。
- 计划中的 `tools` 必须是被选 preset 的子集；否则计划校验失败。
- 文件写入限制在运行目录与 `writeScope`；越界写入由工具守卫拒绝。
- Shell 默认关闭；计划显式开启时，沿用 DSH 的工具审批。
- 网络工具默认关闭；需要时在计划中声明。

### 10.3 凭据

- 计划、提示词、事件、日志中不出现凭据明文。
- 模型调用使用 DSH 的凭据引用；界面只显示 provider id 与模型名。

### 10.4 预算

- 上限：`maxTokens`（run/step）、`maxWallClockSec`、`maxAgents`、`maxConcurrency`、`maxArtifactBytes`。
- 达到上限：取消运行中的派发，状态 `FAILED` 或 `PAUSED`，错误码 `BUDGET_EXCEEDED`。
- 审批页展示估算区间；实际用量写入计算账本。

---

## 11. 配置

```yaml
- id: overdrive
  name: '@overdrive/dsh-overdrive'
  config:
    maxRunsPerSession: 1
    maxSteps: 12
    maxAgents: 4
    maxConcurrency: 2
    defaultMaxTokens: 200000
    defaultMaxWallClockSec: 1800
    artifactInlineBytes: 16384
    retentionDays: 30
    extreme:
      enabled: true
      maxExtraReviews: 3
    recovery:
      resumeOnSessionOpen: true
      scanOnHostStart: false
```

所有字段用 Schemastery 声明默认值与校验；改动经 HMR 生效，但只影响之后创建的 run。

---

## 12. 错误分类

| 代码 | 含义 | 界面动作 | 自动重试 |
| --- | --- | --- | --- |
| `PLAN_INVALID` | 计划 schema/依赖/范围不合法 | 返回 Planner 修正 | 否 |
| `PLAN_STALE` | 批准 hash 与当前计划不符 | 重新展示计划 | 否 |
| `APPROVAL_MISMATCH` | 审批记录缺失/不匹配 | 重新审批 | 否 |
| `MODEL_UNAVAILABLE` | 计划模型不可用且有替补 | 显示切换 | 按计划替补 |
| `MODEL_UNAVAILABLE_HARD` | 无替补 | 等待用户选择 | 否 |
| `PROVIDER_AUTH` | 凭据缺失/失效 | 打开模型设置 | 否 |
| `RATE_LIMITED` | 限流 | 退避提示 | 有限次 |
| `CONTEXT_OVERFLOW` | 步骤上下文超限 | 缩减输入/换模型 | 否 |
| `STEP_FAILED` | 子代理失败 | 查看输出/重试 | 按步骤策略 |
| `STEP_OUTCOME_UNKNOWN` | 结果无法确认 | 待处理，用户确认 | 否 |
| `OUTPUT_MISSING` | 声明产物缺失 | 重试或标记失败 | 按策略 |
| `BUDGET_EXCEEDED` | 超出预算 | 提高预算或取消 | 否 |
| `POLICY_DENIED` | 工具/路径/模型越界 | 修改计划或审批 | 否 |
| `TIMEOUT` | 步骤超时 | 重试/换模型 | 按策略 |
| `CANCELLED` | 用户取消 | — | 否 |
| `INTERNAL` | 插件内部错误 | 查看日志 | 否 |

---

## 13. 部署与兼容性

### 13.1 包结构

```
packages/overdrive/
  package.json          # dsh.bundle.patch + dsh.client
  cordis.patch.yml      # 插件行、preset、UI 装配
  src/host/
    index.ts            # OverdriveService
    config.ts           # Schemastery
    plan.ts             # schema / canonicalize / hash
    state.ts            # 状态机
    scheduler.ts        # DAG / 并发
    dispatch.ts         # subagent 派发
    context.ts          # 提示词与产物
    policy.ts
    recovery.ts
    events.ts           # SessionEventMap 声明
    projection.ts
    delivery.ts
  src/client/
    index.ts
    plan-card.tsx
    run-node.tsx
    command-center.tsx
    agent-window.tsx
    compute-ledger.tsx
    locales.ts
    styles.css
```

### 13.2 安装

```sh
dsh plugin --profile web add @overdrive/dsh-overdrive
# 或安装本地包
dsh plugin --profile web add ./overdrive-0.4.0.tgz
```

依赖的 profile 组合：

- `@deepseek-ai/dsh-base`
- `@deepseek-ai/dsh-session-persistence-jsonl`
- `@deepseek-ai/dsh-session-checkpoint-policy`
- `@deepseek-ai/dsh-jobs-local`
- `@deepseek-ai/dsh-subagent` + `dsh-subagent-spawn-in-process`
- `@deepseek-ai/dsh-llm-deepseek` 或 `dsh-llm-pi-ai`
- Web/Desktop 客户端组合

### 13.3 版本策略

- 锁 DSH 精确版本（本机 npm 安装为 `0.2.1-rc.2`；Desktop 可能捆绑不同版本，M0 对齐）。
- `engines.dsh` 声明兼容范围；对实验性 API 做适配层，避免散落调用。
- 每次 DSH 升级先跑 M0 验证清单。

---

## 14. 与 DSH 现有能力的映射

| Overdrive 需要 | 使用 DSH 能力 | 备注 |
| --- | --- | --- |
| 会话身份 | `SessionId` / `ctx.sessions` | 稳定 |
| Agent 创建与恢复 | `ctx.agents.create/resume/get/list/roots` | `AgentHandle` 持有拆除权 |
| 子代理与模型覆盖 | `ctx.subagent.startActivation` + `agentOptions` | `provider/model/reasoningEffort/maxTokens` |
| 干净上下文 | `spawn` 后端 | 默认 fresh；不使用 fork |
| 工具限制 | `agentPreset` + 工具审批 | 预设按角色拆分 |
| 模型目录 | `ctx.llm.listModels(provider)` | 审批页展示 |
| 持久化 | `dsh-session-persistence-jsonl` | JSONL 日志 |
| 崩溃恢复 | `dsh-session-checkpoint-policy` | 模型请求前、工具调用前、每步前 |
| 自定义记录 | `SessionEventMap` + `ignorable: true` | log-only，不进模型上下文 |
| 投影 | `dsh-session-projection` | 参考 Agent Teams 的 projection |
| 后台任务 | `ctx.jobs.start` | 关闭 UI 不影响 |
| 全屏面板 | `ctx.layout.selectPanel` / `openRightbar(track, fullscreen)` | 全局 main 面板 |
| 会话内节点 | Conversation Node slot | 参考 workflow-run |
| 客户端 RPC | `dsh-api-gateway` / `dsh-api-remotes` | 注册 `overdrive` namespace |
| 可选工作流 | `ctx.workflowEngine.start` | 仅作为主管内部工具，不作为恢复依赖 |
| 可选 Agent Teams | `ctx.agentTeams` | v0.4 不依赖；后续适配 |

---

## 15. 安全边界

- **本地执行。** 不开放网络端口，不创建本地管道；攻击面限制在 DSH 插件与工作区。
- **最小工具集。** 工作 Agent 默认只读写运行目录；写操作受 `writeScope` 约束。
- **审批前置。** 任何工作 Agent 派发前必须有有效批准；计划变更必须重新批准。
- **不信任模型输出。** 计划、产物、评审结论都视为不可信输入；路径、hash、schema 由 Host 校验。
- **日志脱敏。** 事件与提示词落盘前过滤凭据模式；Debug 视图只对本地用户可见。

---

## 16. 验收标准（修订）

| 场景 | 可观察的通过条件 |
| --- | --- |
| 动态主管与整单审批 | 由 DeepSeek 接单；主管可以是目录中的另一模型。审批前工作 Agent 派发数为 0；一次批准后，所有获批步骤完成；重复点击不重复启动。 |
| 混合编组与隔离 | 简单任务与复核任务显示不同团队规模；Debug 视图检查每次派发提示词，只含本步骤指令与显式输入，不含父会话历史（系统提示词与工具 schema 除外）。 |
| 极致模式与可关闭的全屏界面 | 计算账本可见计划指定的额外评审调用；进入 Command Center 有过场；可打开任一 Agent 面板；关闭面板后运行继续。 |
| 中断自动恢复 | 第一步完成、第二步未派发时重启 DSH；第一步产物复用，第二步自动派发。另测「结果未知」分支：标记待处理，不盲目重试。 |
| 返回原会话 | 从会话 A 启动、切到 B，交付仍归入 A；关闭再打开 DSH，结果节点只出现一次。 |
| 预算与策略 | 超出 token 上限时运行停止并显示 `BUDGET_EXCEEDED`；计划外的工具调用被拒绝并记录 `POLICY_DENIED`。 |

---

## 17. 里程碑

| 阶段 | 内容 | 出口条件 | 预估 |
| --- | --- | --- | --- |
| M0 | 7 项 spike（见附录 D） | 全部通过，或明确降级方案 | 2–3 天 |
| M1 | 插件骨架、计划卡、审批、单步派发、交付节点 | 能跑通「一个步骤」的完整闭环 | 1.5 周 |
| M2 | DAG 调度、上下文组装、产物目录、事件与投影 | 多步骤依赖正确，事件可回放 | 1.5 周 |
| M3 | Command Center、Agent 面板、过场、计算账本 | 全屏可观察，关闭不影响执行 | 1.5 周 |
| M4 | 恢复、未知分支、预算、策略、错误分类 | 重启恢复与越界拒绝通过 | 1 周 |
| M5 | 极致模式、测试、打包、文档 | 验收表全绿 | 1 周 |

单人、熟悉 TS/React + DSH 插件的前提下，合计约 6–8 周；不含 DSH 上游 API 变动造成的返工。

---

## 18. 风险与缓解

| 风险 | 概率 | 影响 | 缓解 |
| --- | --- | --- | --- |
| DSH 仍为 `0.2.1-rc.2`，实验 API 变更 | 高 | 返工 | 锁版本；适配层；M0 固化接口清单 |
| 自定义会话记录/投影仍是实验能力 | 中高 | 持久化方案受阻 | `EventStore` 接口隔离；必要时回退插件自有 JSONL（但优先会话日志） |
| 子代理工具限制与 preset 能力不达预期 | 中 | 隔离/权限不达标 | M0 验证；降级为 Host 侧工具守卫 |
| 全屏 UI 在多个 Agent 下性能下降 | 中 | 体验 | 虚拟化；默认人数上限；懒加载窗口 |
| 模型费用超预期 | 中 | 成本 | 预算上限；审批页估算；计算账本 |
| Windows 打包/编码问题 | 中低 | 安装失败 | UTF-8；`dsh plugin add` 实测；避免 bat 中转 |
| 跨会话恢复不完整 | 中 | 重启后不继续 | v0.4 先做会话打开时恢复；Host 启动扫描列为增强 |
| 用户不理解计划/审批 | 中 | 误批 | 计划卡展示理由、预算、完成条件；提供原始 JSON |

---

## 19. 已定决策与剩余开放项

### 已定（2026-12-06）

1. **DSH 关闭后不继续执行。** 任务只在 DSH 进程存活期间跑；重启用会话记录恢复。不引入独立 headless runner。
2. **「每个模型一个窗口」按应用内面板实现。** Command Center 内每个参与 Agent 一个可打开面板；不做 OS 级多窗口。若以后要 OS 窗口，需桌面壳支持，另立版本。
3. **写操作默认共享工作区 + 串行写。** 不启用 worktree 隔离；writer 步骤串行；`writeScope` 做提示与工具守卫。并行写留到后续版本。
4. **默认预算与人数：4 人、并发 2、单 run 200k token。** 全部可配置，默认值可调。

详见项目根 `DECISIONS.md`。

### 剩余开放项

5. **工作 Agent 之间是否开放自由消息？** v0.4 只允许结构化交接与主管追问；Agent Teams 式群聊列为后续。
6. **是否适配 `ctx.agentTeams`？** v0.4 用插件自有任务板/调度；若上游 Team 稳定，再做适配层。
7. **主管能否自行修改已批准计划？** v0.4 不允许；任何范围变化都回到审批。
8. **产物保留期。** 默认 30 天；是否需要「永久保留里程碑产物」待定。

---

## 附录 A · DSH API 对照

| 能力 | API / 包 | 用途 |
| --- | --- | --- |
| Agent 创建 | `ctx.agents.create({ parentAgent, ... })` | 运行根/子级 |
| Agent 恢复 | `ctx.agents.resume(id)` | 冷恢复 |
| Agent 查找 | `ctx.agents.get/list/roots()` | 对账 |
| 子代理派发 | `ctx.subagent.startActivation({ provider, label, request, signal, delivery })` | 每步一个 activation |
| 子代理模型 | `request.agentOptions = { provider, model, reasoningEffort, maxTokens }` | 逐步骤模型 |
| 子代理结果 | `{ childId, messageId?, result, dispose }` | 结算/取消 |
| 模型目录 | `ctx.llm.listModels(providerId)` | 主管推荐与审批 |
| 工具注册 | `ctx.tools.register(...)` | Planner/审批工具 |
| 会话记录 | `SessionEventMap` + `ignorable: true` | 计划/派发/账本 |
| 投影 | `dsh-session-projection` | UI 状态 |
| 后台任务 | `ctx.jobs.start(...)` | 静默执行 |
| 全屏面板 | `ctx.layout.selectPanel(id)` / `openRightbar(track, true)` | Command Center |
| 会话节点 | Conversation Node slot | 计划卡/运行节点 |
| 客户端 RPC | `dsh-api-gateway` / `dsh-api-remotes` | `overdrive` namespace |
| 工具审批 | `dsh-user-approval` / `dsh-client-ui-approval` | Shell/敏感工具 |
| 断点策略 | `dsh-session-checkpoint-policy` | 模型/工具/步骤屏障 |

---

## 附录 B · 计划示例（极致模式）

```json
{
  "planVersion": 1,
  "goal": "审查登录模块改动并给出发布说明",
  "leader": { "role": "lead", "provider": "deepseek", "model": "deepseek-v4-pro", "reasoningEffort": "high" },
  "steps": [
    {
      "id": "review-a",
      "title": "独立审查 A",
      "role": "reviewer-a",
      "model": { "provider": "deepseek", "model": "deepseek-v4-pro" },
      "instruction": "从正确性角度审查改动，输出问题、依据、影响。",
      "inputs": [{ "kind": "text", "ref": "diff", "description": "登录模块改动" }],
      "dependsOn": [],
      "outputs": [{ "name": "issues-a.md", "mediaType": "text/markdown" }],
      "tools": ["fs.read"],
      "writeScope": []
    },
    {
      "id": "review-b",
      "title": "独立审查 B",
      "role": "reviewer-b",
      "model": { "provider": "qwen", "model": "qwen3-8-flash" },
      "instruction": "从安全与边界条件角度审查改动，输出问题、依据、影响。",
      "inputs": [{ "kind": "text", "ref": "diff", "description": "登录模块改动" }],
      "dependsOn": [],
      "outputs": [{ "name": "issues-b.md", "mediaType": "text/markdown" }],
      "tools": ["fs.read"],
      "writeScope": []
    },
    {
      "id": "synthesize",
      "title": "合并评审结论",
      "role": "lead",
      "model": { "provider": "deepseek", "model": "deepseek-v4-pro" },
      "instruction": "比较两路审查，记录取舍，形成已确认问题清单。",
      "inputs": [
        { "kind": "artifact", "ref": "review-a/issues-a.md" },
        { "kind": "artifact", "ref": "review-b/issues-b.md" }
      ],
      "dependsOn": ["review-a", "review-b"],
      "outputs": [{ "name": "issues-final.md", "mediaType": "text/markdown" }],
      "tools": ["fs.read", "fs.write"],
      "writeScope": ["issues-final.md"]
    },
    {
      "id": "release-notes",
      "title": "撰写发布说明",
      "role": "writer",
      "model": { "provider": "deepseek", "model": "deepseek-flash" },
      "instruction": "基于已确认问题清单撰写发布说明。",
      "inputs": [{ "kind": "artifact", "ref": "synthesize/issues-final.md" }],
      "dependsOn": ["synthesize"],
      "outputs": [{ "name": "release-notes.md", "mediaType": "text/markdown" }],
      "tools": ["fs.read", "fs.write"],
      "writeScope": ["release-notes.md"]
    }
  ],
  "compute": { "mode": "extreme", "maxAgents": 4, "maxConcurrency": 3, "maxTokens": 250000, "maxWallClockSec": 2400 },
  "policy": {
    "allowedModels": [
      { "provider": "deepseek", "model": "deepseek-v4-pro" },
      { "provider": "deepseek", "model": "deepseek-flash" },
      { "provider": "qwen", "model": "qwen3-8-flash" }
    ],
    "allowedTools": ["fs.read", "fs.write"],
    "workspace": "."
  },
  "completion": { "criteria": "发布说明覆盖两路审查的全部已确认问题，并列出待解决项。" }
}
```

---

## 附录 C · 事件示例

```json
{
  "type": "overdrive/dispatch-started",
  "payload": {
    "runId": "01J9Z3K4T7YV2Q8M6N1P0R5S8A",
    "taskId": "review",
    "dispatchId": "01J9Z3K4T7YV2Q8M6N1P0R5S8B",
    "attempt": 1,
    "agentId": "sess_child_01J9...",
    "role": "reviewer",
    "provider": "deepseek",
    "model": "deepseek-v4-pro",
    "inputRefs": ["text://diff"]
  }
}
```

```json
{
  "type": "overdrive/attention-required",
  "payload": {
    "runId": "01J9Z3K4T7YV2Q8M6N1P0R5S8A",
    "taskId": "release-notes",
    "code": "STEP_OUTCOME_UNKNOWN",
    "detail": "调用已记录，但没有持久结果；可能已产生文件写入。",
    "options": ["verify-output", "retry", "cancel"]
  }
}
```

---

## 附录 D · M0 验证清单

1. 双面插件在 Desktop 与 Web 加载；HMR 生效；`dsh plugin add` 安装成功。
2. 注册全局 main 面板与全屏右侧栏；能取得稳定 session id。
3. `agentOptions` 起指定 provider/model 的子代理；确认模型、推理强度、冷恢复。
4. `ctx.llm.listModels` 列出所有已配置提供商与模型。
5. 自定义 log-only 事件 + projection：重启后仍在；交付节点只渲染一次。
6. 子代理能调用 workflow/subagent 工具（动态主管路线的关键）；若不能，确认降级方案。
7. 关闭 DSH 再打开：后台任务与会话恢复行为符合预期；据此确认开放决策 Q1。

**M0 是 go/no-go 门。** 第 5 或第 6 项失败时，先改方案再进入 M1。
