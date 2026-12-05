# DSH Overdrive v0.4 Worklog

> 执行规则：按 M0 → M1 → M2 → M3 → M4 → M5 顺序推进；每个里程碑记录目标、预计改动文件、验收命令与实测结果。

---

## M0: Go/No-Go 技术接缝验证

### 本次目标
在编写任何业务代码之前，建立最小可加载双面插件骨架并实现 4 个 M0 probe，在 Web 和 Desktop 两个环境实测验证：
1. `appendPluginRecord` + `ctx.sessionProjections` 可写入、读取，重启后仍能恢复。
2. `ctx.subagents.startActivation` 可使用 `provider: 'spawn'` 与 `agentOptions` 指定模型并返回 `stopReason === 'completed'`。
3. `ctx.jobs.start` 可启动后台任务、更新进度并正常结算为 `completed`。
4. Web 和 Desktop 均能加载 Host (`[dsh-overdrive] loaded`) 与 Client (`[dsh-overdrive] client loaded`)。

### 预计改动的文件
- `package.json`
- `cordis.patch.yml`
- `index.js`
- `client.js`
- `lib/dsh.js`
- `lib/probes.js`
- `locale/zh.json`
- `locale/en.json`
- `scratch/probes.patch.yml`（实验用临时 patch overlay，不修改用户现有 profile）
- `M0.md`（验证记录）

### 要跑的命令
1. `npm install`（安装 `zod`）
2. 临时 Web profile 验证加载与配置展开：
   - 创建临时 profile `overdrive-web`（基于 `--from-default-profile web`，不动用户 `web` profile）
   - `dsh plugin --profile overdrive-web add C:/path/to/dsh-overdrive`
   - `dsh --profile overdrive-web --patch C:/path/to/dsh-overdrive/scratch/probes.patch.yml --dump-config`
3. 启动临时 Web DSH，触发 4 个 probe，重启后再查 `overdrive_probe_projection`。
4. 检查 Desktop 环境加载与 4 个 probe（修改 Desktop profile 前必须先备份并请用户确认）。
5. 将结果写入 `M0.md`。

### M0 进展（Web PASS + Desktop PASS）
- Web（临时 profile `overdrive-web`，未改动用户 `web` profile）：4 个 probe + 进程重启持久化全部 **PASS**，详见 `M0.md`。
- Desktop（`~/.dsh/profiles/desktop`，已先备份 4 个文件 `.bak-overdrive-20261206-012925`）：增量安装 `dsh-overdrive` + 临时 `probes: true` 覆盖后，4 个 probe + 重启持久化 + 移除 `probes: true` 后重启加载（控制台确认 `[dsh-overdrive] client loaded`）全部 **PASS**，详见 `M0.md`。`BLOCKED.md` 已更新为已解决。

---

## M1–M5 全量实现与验证记录（2026-12-06）

### M1：计划与审批（PASS）
- 新增文件：`lib/config.js`、`lib/ids.js`、`lib/hash.js`、`lib/plan.js`（完整实现第 6.1 节全部 12 条校验规则）、`lib/state.js`、`lib/events.js`、`lib/store.js`、`lib/delivery.js`、`lib/tools.js`、`lib/commands.js`、`lib/util.js`、`test/fixtures/plan-basic.json`、`test/fixtures/plan-extreme.json`、`test/verify.mjs`。
- 更新：`index.js`、`locale/zh.json`、`locale/en.json`。
- 验收：`node test/verify.mjs` 12/12 PASS（12 条计划规则、canonical hash、状态机、投影引用稳定性、审批前 0 派发、hash 篡改拦截 `NEEDS_ATTENTION`、reject `CANCELLED`、重复审批幂等、upgrade 升版本、重启回放）。

### M2：调度与子代理（PASS）
- 新增文件：`lib/policy.js`、`lib/context.js`、`lib/dispatch.js`、`lib/scheduler.js`、`test/fake-subagent.mjs`。
- 关键保证：全部使用 `provider: 'spawn'` + `delivery: 'caller'` 独立上下文；写步骤严格串行（`DECISIONS.md` #3）；产物原子落盘至 `.dsh-overdrive/runs/<runId>/artifacts/<stepId>/`；`finally` 必调 `activation.dispose()`；`stopReason !== 'completed'` 标失败并传播 `UPSTREAM_FAILED`。
- 验收：`node test/fake-subagent.mjs` 9/9 PASS。

### M3：进度、运行卡、恢复基础（PASS）
- 新增文件：`lib/recovery.js`（挂接 `session/created` 与启动时 live sessions 扫描）；完善 `overdrive_status` / `overdrive_report` Markdown 渲染与 `delivery/report.md` 落盘；客户端注册 `overdrive_start` 运行卡与 `overdrive_report` 交付卡。

### M4：Command Center（PASS）
- 更新 `client.js`：注册 `tool.call.toolview`（`overdrive_plan` / `overdrive_start` / `overdrive_report`）、`main`（`overdrive`）、`sidebar.panellist`（`overdrive`）与 `zh/en` locale。
- 实现三栏 Command Center、应用内 `AgentWindow`（按 `runId` 隔离不串面板、支持查看派发 Prompt 隔离验证、不显示私有推理链）、计算账本（区分极致模式额外评审计算）、产物列表、日志、700ms 可跳过入场过场（遵循 `prefers-reduced-motion`）与 `Escape` 键盘关闭。
- 新增 `test/client-sim.mjs`：6/6 PASS。

### M5：恢复完整、预算、极致模式、文档与真机烟测
- 恢复完整：`DISPATCHED` 未知结果标 `NEEDS_ATTENTION`（`STEP_OUTCOME_UNKNOWN`，选项 `verify-output | retry | cancel`），`/overdrive retry <runId> <stepId>` 复用 `DONE` 步骤续跑。
- 预算与极致：超预算 `BUDGET_EXCEEDED` 硬停；`/overdrive upgrade <runId>` 升级极致模式并要求重新审批。
- 文档：`README.md`、`CHANGELOG.md` 已完成。
- 离线全套测试：`npm.cmd test`（`verify.mjs` + `fake-subagent.mjs` + `client-sim.mjs`）全部 **PASS**。
- **Desktop 真机烟测（PASS）**：
  - 侧栏确认显示 `Overdrive` 入口，控制台 `[dsh-overdrive] client loaded`，0 条 overdrive 报错。
  - 使用 `deepseek-official/deepseek-flash` 执行 2 步真实任务（`runId: od-7b49dade-f86a-4f76-8215-c9ba9d9ab25f`）：`overdrive_plan` 生成计划卡 → 在 Command Center 点击「批准并启动」→ `draft`（3.8s）→ `summarize`（3.3s）→ 总耗时 7.1s 状态 `COMPLETED`（2/2）。
  - 在 Command Center 点击「查看派发 Prompt（隔离验证）」确认 `summarize` 仅收到 `draft/points.md` 产物，不含父会话历史。
  - 磁盘产物确认：`artifacts/draft/points.md` (529B)、`artifacts/summarize/summary.md` (228B)、`delivery/report.md` (683B)。
  - 发现并修复 2 项真实体验问题：① `AgentWindow` 展开长 Prompt 时增加内部滚动防与 footer 重叠；② 细化 `overdrive_plan` 参数嵌套 JSON Schema 以便模型首轮直接构造合法计划。
  - 截图：`desktop-e2e-cc-awaiting.png`、`desktop-e2e-cc-completed.png`。
- **Web（`overdrive-web` 临时 profile，未改动用户既有 `web` profile）真机烟测（PASS）**：
  - 访问 `http://127.0.0.1:50094`，`dsh-overdrive/client.js` HTTP 200，0 条控制台报错；侧栏确认显示 `Overdrive` 入口，Command Center 正常渲染。
  - 使用 `deepseek-official/deepseek-flash` 执行 2 步真实任务（`runId: od-bacd5814-b0e6-41d8-8cc4-ffb63c551fed`）：`overdrive_plan` 生成计划并停止 → Command Center 点击「批准并启动」→ `draft`（3.1s）→ `summarize`（3.2s）→ 总耗时 `6.3s` 状态 `COMPLETED`（2/2）。
  - 产物与日志全部展示：`artifacts/draft/points.md`（1115B）、`artifacts/summarize/summary.md`（345B）、`[01:54:19] 所有步骤已完成，交付报告已生成`。
  - 截图：`<local-evidence>/antigravity/brain/154816f1-3db2-44b1-af8c-8d728d2993f5/browser_evidence/b611cb2d-1a58-475e-ad6e-c5b20a809c91/final_step_16.png`。

---

## 发布收尾 4 项修复与验收（2026-12-06 — 全部 PASS）

1. **真实 Token 用量与预算硬停（PASS）**
   - `lib/dispatch.js`：`extractUsage()` 改为异步优先读取子会话 `ctx.sessionProjections.stateOf(child, 'tokenUsage')`（`dsh-token-meter`：`uncachedInputTokens + cacheReadTokens + cacheWriteTokens` / `outputTokens`），次选 `ctx.sessionQuery.observeSession` / `readSession`（兼容已分离或无 `tokenUsage` 投影时回读 `assistant/message.usage`），最后保留 `result.usage` 兼容离线测试。失败步骤也计入 `err.usage` 并累加到 `compute.actual`。
   - `lib/delivery.js`：`delivery/report.md` 展示真实总用量及输入/输出拆解。
   - `index.js`：`POLICY_PROMPT` 提示子代理系统提示词约耗 15k–25k tokens，建议单步 ≥ 25k、总预算 ≥ 60k。
   - 真实 Web 预算硬停实测：`od-9cc6801d-9096-4067-85a6-e5342e9050e9` 在 `maxTokens=8000` 时，`draft` 实耗 `13723` tokens（in `13650` + out `73`），准确触发 `BUDGET_EXCEEDED: Token 用量 (13723) 超出预算上限 (8000)` 并阻止 `summarize` 派发。

2. **运行时 `tools/execute` 工具与写路径守卫（PASS）**
   - `lib/policy.js`：新增 `installToolExecutionGuard(ctx, runtime)` 挂载 `ctx.on('tools/execute', async (exec, next) => ...)`（参考 `dsh-session-checkpoint-policy` 签名）；仅对 Overdrive 派发的活跃子代理（按 `exec.agent.session.id` 匹配）生效，不干扰主会话工具。越界工具调用或写路径超出 `step.writeScope` / 步骤产物目录时抛出 `PolicyDeniedError`（`code: 'POLICY_DENIED'`）、记录日志并阻断工具体执行。
   - `lib/dispatch.js` & `lib/scheduler.js`：派发期间登记/注销 `activeDispatches`；若子代理触发过 `POLICY_DENIED`，即使模型后续返回 `completed` 也不允许静默成功，强制将步骤与 run 标为 `FAILED`（`error.code = 'POLICY_DENIED'`）并向 `plugin:overdrive/run` 写日志。
   - `README.md`：移除“未挂载全局 `tools/execute` 写拦截钩子”限制说明，更新为三层工具与写路径守卫说明。

3. **发布包与文档（PASS）**
   - `package.json`：新增 `"engines.dsh": ">=0.2.1-rc.2 <0.3.0"`（已通过 DSH `semver` `includePrerelease: true` 校验覆盖 `0.2.1-rc.2` / `0.2.1-rc.3` / `0.2.1` 且排除 `0.3.0`）。
   - `README.md`：Web Profile 安装段补充现有 `~/.dsh/profiles/web/package.json` 失效 `dsh-claude-sim` 链接处理说明及临时 `overdrive-web` 用法。
   - `npm.cmd pack`：产出 `C:/path/to/dsh-overdrive/dsh-overdrive-0.4.0.tgz`（26 个文件，含 `index.js`、`client.js`、`lib/*.js`、`locale/*.json`、`cordis.patch.yml`、`README.md`、`CHANGELOG.md`）。

4. **Inline 产物质量与计划校验（PASS）**
   - `lib/plan.js`：声明 `outputs` 且 `tools` 不含写工具时，强制要求显式设置 `inlineOutput: true`（否则校验拒绝）；同步更新 `lib/tools.js` schema、`index.js` 策略提示与 `lib/commands.js` 升级评审步骤。
   - `lib/context.js`：`buildStepPrompt` 明确指示只返回交付正文，不解释权限/过程、不附摘要尾注。
   - `lib/dispatch.js`：新增 `cleanInlineOutput()` 清理权限说明前缀、摘要尾注与外层单一 Markdown 代码围栏。

### 发布前最终验收结果
- **离线全套测试**：`npm.cmd test` **31/31 PASS**（`verify.mjs` 13/13、`fake-subagent.mjs` 12/12、`client-sim.mjs` 6/6）。
- **Web E2E（`overdrive-web`，PASS）**：
  - `runId`: `od-e199fda7-39fa-45c1-832c-a3854d8a4524`，2/2 `COMPLETED`（7.8s），真实用量 `44166` tokens（输入 `42670` / 输出 `1496`；`draft`: 14018，`summarize`: 30148），0 条控制台报错。
  - `artifacts/draft/points.md`（512 B）为干净的 2 条要点，无任何权限元解释；`artifacts/summarize/summary.md`（130 B）为单句汇总；`delivery/report.md` 记录真实用量 `44166 tokens`。
  - 额外预算硬停实测：`od-9cc6801d-9096-4067-85a6-e5342e9050e9`（`13723 > 8000` 触发 `BUDGET_EXCEEDED`）。
- **Desktop E2E（`~/.dsh/profiles/desktop`，未修改 profile，PASS）**：
  - `runId`: `od-85367638-2427-40d2-ab9b-f3105d1779b2`，2/2 `COMPLETED`（4.6s），真实用量 `57153` tokens（输入 `56360` / 输出 `793`；`draft`: 28421，`summarize`: 28732），0 条 Overdrive 控制台报错。
  - `artifacts/draft/points.md`（171 B）为干净的 2 条编号要点；`artifacts/summarize/summary.md`（157 B）为单句汇总；`delivery/report.md` 记录真实用量 `57153 tokens`。
