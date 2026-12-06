# DSH Overdrive (`dsh-overdrive` v0.5.1)

计划驱动、先审批后派发、独立上下文、多模型协作的 DeepSeek Harness (DSH) 双面插件。

> **兼容版本**：已在 DSH CLI `0.2.1-rc.2`（Web）与 DeepSeek Harness Desktop `0.2.1-rc.3`（Electron）实测验证。升级 DSH 主版本后，建议先重新开启 `probes: true` 重跑 M0 验证（参见 `M0.md`）。

> **路径占位**：下文用 `C:/path/to/dsh-overdrive` 表示本仓库的本地路径；`%USERPROFILE%` / `%APPDATA%` / `%LOCALAPPDATA%` 是 Windows 环境变量；`~/.dsh` 是 DSH home。请按你的实际路径替换。

---

## 界面

![暖白主题：审批舞台与工作台](docs/overdrive-light.png)

![深色主题：窄屏单栏布局](docs/overdrive-dark.png)

- **暖白 / 深色**：右上角一键切换，偏好保存在本地；两套主题都由插件内联 CSS 提供，不加载外部图片、字体或音频。
- **审批舞台**：任务名、参与模型、写入范围与 Token 上限居中展示；批准后舞台随真实状态切换。
- **成员抽屉**：点击成员名查看该步骤收到的上游材料、公开产物、耗时与用量。
- **步骤交接**：显示谁在等谁、上游产出了哪些文件；点击直接跳到对应步骤。
- **窄屏与全屏**：容器查询自动切换单栏；宿主支持时可直接进入全屏。
- **转场与音效**：700ms 转场可跳过；合成音效默认关闭。

---

## 核心特性

- **先计划、后审批、再执行**：模型调用 `overdrive_plan` 提交 `planVersion: 1` DAG 计划并渲染计划卡；审批前工作子代理派发数为 `0`。
- **强哈希防篡改**：对规范化 JSON 计算 `sha256` `planHash`；篡改或不一致时拒绝启动并标记 `NEEDS_ATTENTION`。
- **独立上下文派发**：所有工作子代理通过 `ctx.subagents.startActivation({ provider: 'spawn', delivery: 'caller', agentOptions })` 启动，输入仅来自声明的 `inputs` 与上游依赖产物，不携带父会话历史。
- **共享工作区 + 串行写**（`DECISIONS.md` #3）：带 `writeScope` 或写工具的步骤严格串行执行，只读步骤按 `maxConcurrency` 并发。
- **单一事实源与检查点恢复**：每次状态变更将完整 `RunState` 快照写入 `plugin:overdrive/run` 会话记录，并投影到 `overdrive` key。进程重启后复用 `DONE` 步骤，已派发但结果未知的步骤标记 `NEEDS_ATTENTION`（`STEP_OUTCOME_UNKNOWN`）等待用户确认，不盲目重试。
- **Command Center 与应用内 Agent 面板**（`DECISIONS.md` #1）：侧栏提供 `Overdrive` 全局面板，含跨会话任务列表、DAG 步骤树、应用内 Agent 面板（支持查看派发 Prompt 隔离视图）、计算账本（区分极致模式额外评审计算）、产物列表与日志。
- **审批前换主管**：审批舞台下拉或 `/overdrive leader` 更换主管；最终交付步骤同步更新，生成新 revision，旧 `planHash` 的审批无法启动新版计划。
- **预算硬约束**（`DECISIONS.md` #4）：默认上限 `4` 人、并发 `2`、单 run `200,000` tokens、`1800s`；超限时中止调度并记录 `BUDGET_EXCEEDED`。
- **可视化设置**：设置弹窗的「Overdrive 设置」分区与「插件 → Overdrive → 配置」共用一张表单，可调整全部运行上限；保存后只影响新计划，运行中的任务按已批准计划继续。

---

## 安装

先在插件目录安装依赖（`zod`）：

```powershell
Set-Location C:\path\to\dsh-overdrive
npm.cmd install
```

### Web Profile

```sh
dsh plugin --profile web add C:/path/to/dsh-overdrive
dsh --profile web
```

> **提示**：若现有 `~/.dsh/profiles/web/package.json` 中存在失效的本地链接（例如已删除的 `dsh-claude-sim`），直接执行 `dsh plugin --profile web add` 会校验失败；请先清理该失效链接，或使用独立临时 profile（如 `overdrive-web`）：
>
> ```sh
> dsh --profile overdrive-web --from-default-profile web --dump-config
> dsh plugin --profile overdrive-web add C:/path/to/dsh-overdrive
> dsh --profile overdrive-web
> ```

### Desktop Profile

Desktop profile（`~/.dsh/profiles/desktop`）由 Electron 应用独占，CLI 的 `dsh plugin --profile desktop` 会被拒绝。可通过以下任一方式安装：

1. **方式 A（推荐）**：打开 DeepSeek Harness Desktop → 设置 → 插件 → 安装本地包 → 选择 `C:/path/to/dsh-overdrive` → 重启。
2. **方式 B（手动增量修改，修改前务必备份 `package.json`、`cordis.patch.yml`、`cordis.yml`、`pnpm-lock.yaml`）**：
   - 在 `dependencies` 新增 `"dsh-overdrive": "link:C:/path/to/dsh-overdrive"`；
   - 在 `dsh.profile.bundles` 追加 `"dsh-overdrive"`；
   - 在 `~/.dsh/profiles/desktop/node_modules/dsh-overdrive` 创建指向 `C:/path/to/dsh-overdrive` 的 Directory Junction；
   - 重启 Desktop。

### 卸载

- Web：`dsh plugin --profile web remove dsh-overdrive`
- Desktop：在插件页卸载，或从 `~/.dsh/profiles/desktop/package.json` 移除依赖与 bundle 条目并删除 `node_modules/dsh-overdrive` 链接。

---

## 设置页

插件注册两个入口，共用同一张表单：

- **设置 → Overdrive 设置**：设置弹窗侧栏中的独立分区。
- **插件 → Overdrive → 配置**：插件行自己的配置页。

可调字段：每会话并发任务上限、计划最大步骤数、最大 Agent 数、最大并发步骤数、单任务默认 Token 上限、单任务默认超时、内联产物上限、单步输入字符上限、产物保留天数（预留）、M0 探针开关（需重启插件生效）。

保存语义：写入当前 profile 的 Cordis patch；**只影响之后的新计划**，运行中的任务继续使用已批准计划里的预算和并发设置。`retentionDays` 当前仅预留，尚未执行自动清理。

---

## 配置项（`cordis.patch.yml`）

```yaml
- id: dsh-overdrive
  config:
    maxRunsPerSession: 1
    maxSteps: 12
    maxAgents: 4
    maxConcurrency: 2
    defaultMaxTokens: 200000
    defaultMaxWallClockSec: 1800
    artifactInlineBytes: 16384
    maxInputChars: 20000
    retentionDays: 30
    probes: false
```

---

## 工具与命令

### 模型工具

- `overdrive_plan`：校验并提交完整 `planVersion: 1` 计划，写入 `AWAITING_APPROVAL` 状态并渲染计划卡。
- `overdrive_start`：校验 `runId` / `planHash` 并通过 `ctx.approval.request` 请求用户审批后启动后台任务。
- `overdrive_status`：查询运行状态、步骤进度、耗时与计算账本。
- `overdrive_report`：获取最终交付报告。
- `overdrive_cancel`：取消任务并中止后台作业与子代理。

### 用户斜杠命令

- `/overdrive approve <runId> <planHash>`：用户直接批准并启动（不二次弹窗，幂等）。
- `/overdrive reject <runId> [reason]`：拒绝计划，状态置为 `CANCELLED`。
- `/overdrive cancel <runId> [reason]`：取消运行中的任务。
- `/overdrive status [runId]`：查看 Markdown 状态摘要。
- `/overdrive retry <runId> <stepId>`：用户确认后重跑 `NEEDS_ATTENTION` / `FAILED` 步骤。
- `/overdrive upgrade <runId>`：升级为极致模式（生成新 revision 并插入独立评审步骤，需重新审批）。
- `/overdrive leader <runId> <planHash> <index>`：审批前更换主管（更新最终交付步骤，生成新 revision，旧审批失效）。
- `/overdrive list`：列出当前会话的所有 Overdrive 任务。

---

## 测试

```powershell
Set-Location C:\path\to\dsh-overdrive
npm.cmd test
```

包含三套离线测试（共 36 项，不消耗真实模型额度）：
1. `test/verify.mjs`（15 项）：12 条计划校验规则 + `inlineOutput` 一致性、最终步骤模型一致性、`cleanInlineOutput` 清理、canonical hash、状态机、投影、审批幂等、换主管令旧审批失效、篡改拦截、重启回放。
2. `test/fake-subagent.mjs`（12 项）：DAG 依赖顺序、上下文隔离、并发上限、写步骤串行、失败传播、取消清理、替补模型、极端模式评审账本、真实 `tokenUsage`/`sessionQuery` 用量提取、预算超限 `BUDGET_EXCEEDED`、运行时 `tools/execute` 越界工具/写路径 `POLICY_DENIED` 拦截、重启恢复与 `/overdrive retry`、多会话隔离。
3. `test/client-sim.mjs`（9 项）：Client 模块加载、PlanCard / RunCard / ReportCard、Command Center 空状态、技术档案舞台与成员抽屉、主题切换、步骤交接、旧 run 兼容、设置页与插件行配置。

---

## 已知限制与设计边界

- **应用内面板**：每个 Agent 对应 Command Center 内的独立面板，不做 OS 级多窗口（`DECISIONS.md` #1）。
- **进程生命周期**：DSH 关闭后后台任务随之停止，不引入独立守护进程；重新打开后基于 `plugin:overdrive/run` 会话记录恢复（`DECISIONS.md` #2）。
- **写路径与工具守卫**：默认共享工作区 + 串行写；`step.tools` 与 `writeScope` 在计划校验、派发前策略复检与运行时 `tools/execute` waterfall 守卫三层强制执行（仅拦截 Overdrive 派发的子代理，不影响主会话工具）；越界调用将被拒绝、记录 `POLICY_DENIED` 日志并终止步骤。
- **设置生效范围**：设置页保存只影响之后的新计划；运行中的任务按已批准计划继续。`retentionDays` 当前仅预留，尚未执行自动清理；`probes` 切换需重启插件生效。
- **桌面端视觉与音效**：暖白/深色主题、窄屏布局和成员抽屉已在 Web 实测；Desktop 的全屏与合成音效仍待实机验证。自动化浏览器可能拒绝剪贴板权限，此时复制按钮会退化为显示原文供手动复制。
- **实验 API 依赖**：`appendPluginRecord`、`ctx.sessionProjections`、`ctx.subagents` 属于 DSH 实验接缝，升级 DSH 前请先重跑 `probes: true` 验证。
