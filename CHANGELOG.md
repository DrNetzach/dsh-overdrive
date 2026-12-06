# Changelog

## 0.5.1 (2026-12-06)

### Added
- **技术档案界面**：暖白 / 深色双主题、可切换全屏、可跳过转场、默认关闭的合成音效；全部样式内联，无外部图片、字体或音频。
- **审批舞台与成员抽屉**：审批时集中展示任务名、成员模型、写入范围与 Token 上限；点击成员打开详情抽屉，查看上游材料与公开产物。
- **审批前更换主管**：新增 `/overdrive leader`，更新最终交付步骤并生成新 revision；旧 planHash 的审批无法启动新版计划。
- **步骤交接、运行耗时与用量占位**：展示上游→下游交接与产物；运行中步骤显示实时耗时，用量未回报时显示「尚未回报」。
- **交付路径复制与窄屏布局**：交付产物可复制项目内路径，Command Center 使用容器查询适配窄窗口。

### Fixed
- 缺少 `plan.steps` 的旧 run / M0 探针记录不再让 Command Center 崩溃（补充防御性读取与回归测试）。

## 0.5.0 (2026-12-06)

### Added
- **可视化设置页**：DSH「设置 → Overdrive 设置」分区与「插件 → Overdrive → 配置」行配置页共用同一张表单，覆盖全部运行配置（每会话并发、最大步骤、Agent 数、并发、Token/时间上限、内联产物、输入字符、保留天数预留、M0 探针）。
- **可变配置（volatile）**：新增 `lib/config-schema.js`，Host `Config` 字段全部声明为 `.volatile()`；`resolveConfig()` 返回实时 getter 门面，设置保存后新计划立即读取新值，运行中的任务继续使用已批准计划。
- **设置测试**：新增 volatile 配置实时读取、设置分区渲染/保存、插件行配置页渲染测试；全套测试 `34/34`。
- **配置项**：`maxInputChars` 加入 `cordis.patch.yml` 默认配置。

### Notes
- 设置保存写入当前 profile 的 Cordis patch；只影响新计划。
- `retentionDays` 仍为预留字段，尚未执行自动清理；`probes` 切换需重启插件生效。

## 0.4.0 (2026-12-06)

### Added
- **M0 验证**：完成 Web (`0.2.1-rc.2`) 与 Desktop (`0.2.1-rc.3`) 双环境 `appendPluginRecord`、`sessionProjections`、`subagents.startActivation` + `agentOptions`、`jobs.start` 及重启持久化验证（见 `M0.md`）。
- **M1 计划与审批**：实现 `lib/plan.js`（12 条计划校验规则与规范化）、`lib/hash.js`（canonical JSON + SHA-256）、`lib/state.js`（不可变 RunState 状态机）、`lib/events.js` 与 `lib/store.js`（`plugin:overdrive/run` 单一事实源与 `overdrive` 投影）、5 个工具（`overdrive_plan` / `start` / `status` / `report` / `cancel`）及 `/overdrive` 命令族。
- **M2 调度与子代理**：实现 `lib/scheduler.js`（DAG 调度、`maxConcurrency` 并发控制、写步骤严格串行）、`lib/dispatch.js`（`spawn` 独立上下文 + `agentOptions` + 替补模型 + 产物原子落盘与校验）、`lib/context.js`（严格隔离提示词组装）、`lib/policy.js`（运行时模型/工具/路径/预算复检）。
- **M3 进度与恢复基础**：实现 `lib/delivery.js`（交付报告生成与 Markdown 渲染）、`lib/recovery.js`（`session/created` 与启动时检查点恢复）、`overdrive_start` 运行卡与 `overdrive_report` 交付卡。
- **M4 Command Center**：实现侧栏 `Overdrive` 入口、`main` 全局 Command Center 面板、跨会话任务切换、应用内 `AgentWindow` 面板（含派发 Prompt 隔离检查器）、计算账本、产物/日志视图、700ms 可跳过入场过渡（遵循 `prefers-reduced-motion`）与键盘可访问性（`Escape` 关闭）。
- **M5 恢复完整、预算、极致模式与测试**：支持 `STEP_OUTCOME_UNKNOWN` 人工确认选项、`/overdrive retry`、`/overdrive upgrade` 极致模式升级、超预算 `BUDGET_EXCEEDED` 硬停机，以及 `verify.mjs`、`fake-subagent.mjs`、`client-sim.mjs` 全套测试（31/31）。
- **发布收尾增强**：
  - 接入 `dsh-token-meter` 的 `tokenUsage` 投影与 `ctx.sessionQuery` 回退，采集真实输入/输出 Token 用量并驱动预算硬停。
  - 挂载 `tools/execute` waterfall 运行时策略守卫（仅作用于 Overdrive 派发的子代理，不影响主会话），越界工具或越界写路径拒绝执行、记录 `POLICY_DENIED` 并终止步骤。
  - 计划校验要求无写工具的输出步骤显式声明 `inlineOutput: true`，配合提示词约束与 `cleanInlineOutput()` 确保交付产物干净无元解释。
  - 补齐 `engines.dsh` (`>=0.2.1-rc.2 <0.3.0`) 与发布 tarball (`dsh-overdrive-0.4.0.tgz`)。
