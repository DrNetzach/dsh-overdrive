# DSH Overdrive 发布收尾交接单（历史文档）

> **历史文档**：本交接单记录发布收尾前的状态。文中的 4 项已在 2026-12-06 修复并验收（`npm test` 31/31，Web/Desktop E2E 通过）；当前发布状态以 `README.md`、`CHANGELOG.md`、`WORKLOG.md` 为准。

**日期**：2026-12-06
**项目目录**：`C:/path/to/dsh-overdrive`
**当时状态**：M0–M5 已实现；`npm test` 27/27；Desktop + Web E2E 已跑通；发布验收还有 4 项待修。
**目标**：修完 4 项，产出 `dsh-overdrive-0.4.0.tgz`，让 Web + Desktop 可安装、可发布。
**路径占位**：`C:/path/to/dsh-overdrive` 指本仓库本地路径；`%USERPROFILE%` / `%APPDATA%` / `%LOCALAPPDATA%` 是 Windows 环境变量；`~/.dsh` 是 DSH home；`<workspace>` 是运行任务的 workspace 根。

---

## 一分钟状态

- 不是从零开始：Host 18 个模块、Client 53KB UI、三套测试都已存在。
- 功能闭环已经真跑通：Desktop E2E `od-7b49dade-f86a-4f76-8215-c9ba9d9ab25f`、Web E2E `od-bacd5814-b0e6-41d8-8cc4-ffb63c551fed`，都是 2/2 `COMPLETED`。
- Desktop profile 已增量安装 `dsh-overdrive`，有 4 个备份；`probes: true` 已移除。
- 现在只剩“发布最后一公里”：真实用量、运行时工具防线、打包、Web E2E 产物质量。

**不要重写已通过的部分；只修下面 4 项，并重跑验收。**

---

## 已验证 PASS（不要重做）

| 项 | 证据 |
| --- | --- |
| M0 Web + Desktop | 4 probe + 重启持久化 + `probes:false` 加载，见 `M0.md` |
| 离线测试 | `npm.cmd test`：`verify.mjs` 12/12、`fake-subagent.mjs` 9/9、`client-sim.mjs` 6/6 |
| Desktop E2E | `od-7b49d...`，2/2 COMPLETED，产物在 `<workspace>/.dsh-overdrive/runs/od-7b49d.../` |
| Web E2E | `od-bacd5...`，2/2 COMPLETED，截图在 `.gemini/.../final_step_16.png` |
| Desktop profile | 只增量加了 `dsh-overdrive`；`package.json` diff 只有依赖 + bundle；`cordis.patch.yml` / `cordis.yml` / `pnpm-lock.yaml` 与备份逐字节一致 |
| 备份 | `~/.dsh/profiles/desktop/*.bak-overdrive-20261206-012925` |
| 测试质量 | 真模块、`node:assert`、无 TODO/`assert(true)` |

---

## 发布收尾清单（按顺序修）

### 1. 真实 token 用量为 0，预算等于没生效（必须）

**现象**：两个 E2E 的 `plugin:overdrive/run` 里所有步骤都是 `usage: {tokensIn:0, tokensOut:0}`；`delivery/report.md` 写“实际用量: 0 tokens”。预算检查用的就是这些 0，所以真实任务里 `maxTokens` 永远不触发。

**根因**：`lib/dispatch.js` 的 `extractUsage()` 读 `result.usage`（`SubagentResult` 没有这个字段）和 `childSession.stats`（Session 没有 `.stats`），最后返回 0。

**修法（二选一，优先 A）**：

- **A. 用 `tokenUsage` 投影**：环境里有 `dsh-token-meter`（Web profile 已确认；Desktop 用 `dsh --profile web --dump-config | grep session-stats` 或 Desktop 日志确认）。子会话的投影里有 `totals.uncachedInputTokens / cacheReadTokens / cacheWriteTokens / outputTokens`。
  ```js
  const child = ctx.sessions.get(childId)
  const usage = child ? ctx.sessionProjections.stateOf(child, 'tokenUsage') : null
  const tokensIn = (usage?.totals?.uncachedInputTokens ?? 0)
    + (usage?.totals?.cacheReadTokens ?? 0)
    + (usage?.totals?.cacheWriteTokens ?? 0)
  const tokensOut = usage?.totals?.outputTokens ?? 0
  ```
  如果子会话在 activation 结算后已不在 `ctx.sessions`，改用 `ctx.sessionQuery` 读它的 `tokenUsage`/`assistant/message`。
- **B. 读子会话 `assistant/message.usage`**：子会话日志的 `assistant/message.data.usage` 里有 provider 上报的 `inputTokens`/`outputTokens`；用 `ctx.sessionQuery` 或 session stats 读取。不要用已废弃的 `session.snapshotEvents()` 做新逻辑。

**同时改**：
- `lib/scheduler.js` 的预算检查改用真实 usage。
- `test/fake-subagent.mjs` 保留注入测试，但补一条“真实子会话 usage > 0”的断言（E2E 层）。
- 重跑 Desktop + Web E2E，确认 `delivery/report.md` 的 token 数不再为 0。

### 2. 工具/写路径没有运行时拦截（必须）

**现象**：`lib/policy.js` 只在计划校验时检查 `step.tools`/`writeScope`；运行时靠 `lib/context.js` 把约束写进 prompt 让模型自觉。README 也写了“未挂载全局 `tools/execute` 写拦截钩子”。验收项“计划外工具调用被拒绝并记录 `POLICY_DENIED`”没真正满足。

**修法（二选一，优先 A）**：

- **A. 加 `tools/execute` waterfall 守卫**：在 Host 插件里注册一个围绕工具执行的 waterfall，按 `exec.agent.session.id` 找到当前 run/step，检查 `exec.name` 是否在 `step.tools`、写路径是否在 `step.writeScope`/run 目录内；越界抛 `POLICY_DENIED` 并写日志/事件。
  - 具体事件签名以 `dsh-session-checkpoint-policy` 的 `tools/execute` 包装为参考；不要猜。
  - 只拦 Overdrive 派发的子代理（有 run/step 映射），不要影响主会话工具。
- **B. 按步骤选 `agentPreset`**：给 reader/writer/lead 各做一个 preset，`startActivation` 时传 `agentPreset`，从工具集层面限制。需要 `dsh-agent-preset` 配置；比 A 重。

**同时改**：
- 补一条测试：fake subagent 尝试调用 `step.tools` 外的工具（如 `fs.write` 或 `bash`），应返回 `POLICY_DENIED`，run 不静默成功。
- README 删除“未挂载全局 `tools/execute` 写拦截钩子”的限制说明（修好后）。

### 3. 发布包缺东西（必须）

- `package.json` 加 `engines.dsh`，例如 `">=0.2.1-rc.2 <0.3.0"`（按 DSH 插件管理器的兼容语义确认；已实测 rc.2/rc.3）。
- 跑 `npm.cmd pack`，产出 `dsh-overdrive-0.4.0.tgz`，确认 `files` 里包含 `index.js`、`client.js`、`lib/*.js`、`locale/*.json`、`cordis.patch.yml`、`README.md`、`CHANGELOG.md`。
- `README.md` 的 Web 安装段补一句：用户现有 `~/.dsh/profiles/web/package.json` 里有失效的 `dsh-claude-sim` 链接，直接 `dsh plugin --profile web add` 会失败；先清理该链接，或用临时 profile `overdrive-web`。

### 4. Web E2E 产物有模型元解释（质量项）

**现象**：Web 的计划把写文件的 `draft` 步骤只配了 `tools:["fs.read"]`、`writeScope:[]`，模型返回“我没有写权限，所以把内容贴在这里”的元解释，调度器把它原样写进 `points.md`。流程完成，但产物不干净。

**修法**：
- `lib/plan.js` 加规则：`step.outputs` 非空且 `step.tools` 里没有写工具时，要么拒绝计划，要么要求显式 `inlineOutput: true`。
- `lib/context.js` 的 prompt 明确：“只返回交付正文，不要解释权限或过程；若无法写文件，只返回正文内容。”
- `lib/dispatch.js` 对 inline 输出做前后缀清理（去掉“由于本步骤的权限范围…”这类元解释）。
- 重跑 Web E2E，确认 `points.md` 是干净的 2 条要点。

---

## 授权与边界

- Desktop profile 已装好 `dsh-overdrive`；**不要重复改 profile**。需要重启 Desktop 做 E2E 可以启动；不要杀现有 `dsh --profile web --port 8123` 进程。
- API/模型不通：可以自己试最多 2 条文档化替代方案，记录在 `WORKLOG.md`。
- 不改架构（不加进程/管道/SQLite/独立 gateway）、不改 `DECISIONS.md` 四项、不动审批/预算/权限/安全边界、不动用户其他插件、不对外发布。
- 只有“两条路都走不通”或“要改架构/发布/删数据”才写 `BLOCKED.md` 停。

**产品决策（不要再问）**：

1. 每个模型一个窗口 = 应用内面板，不做 OS 多窗口。
2. DSH 关闭后不继续执行。
3. 默认共享工作区 + 串行写，不做 worktree 隔离。
4. 默认 4 人、并发 2、单 run 200k token，可配置。

详见 `DECISIONS.md`。

---

## 修完的验收命令

```powershell
Set-Location C:\path\to\dsh-overdrive
npm.cmd test
npm.cmd pack
```

然后：

1. Desktop E2E：重启 Desktop，跑一个两步小任务（`deepseek-flash`），确认 2/2 COMPLETED、`usage.tokensIn/tokensOut > 0`、产物干净。
2. Web E2E：`overdrive-web` 临时 profile 再跑一次，确认同样。
3. 更新 `WORKLOG.md`、`M0.md`、`README.md`；把 4 项标 PASS。
4. 最终报告：`dsh-overdrive-0.4.0.tgz` 路径、测试输出、两次 E2E 的 runId/usage、已知限制。

---

## 新窗口第一件事

1. 读 `HANDOFF.md`（本文件）。
2. 读 `M0.md`、`WORKLOG.md`、`README.md`、`DECISIONS.md`。
3. 先修 1（usage），再修 2（tool guard），再修 3/4。
4. 跑 `npm.cmd test`、`npm.cmd pack`、Desktop/Web E2E。
5. 更新 `WORKLOG.md` / `M0.md`，报最终结果。
