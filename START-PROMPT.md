# 给落地 AI 的接续提示词（历史文档）

> **历史文档**：本提示词用于发布收尾前的接续；4 项修复已在 2026-12-06 完成，最终状态以 `README.md`、`CHANGELOG.md`、`WORKLOG.md` 为准。
> 直接整段复制给 GPT-6.2（或同级 coding agent）。它需要终端、文件读写、执行测试的权限。
> 路径占位：`C:/path/to/dsh-overdrive` 指本仓库本地路径；`%USERPROFILE%` / `%APPDATA%` 是 Windows 环境变量；`~/.dsh` 是 DSH home。

---

你是负责把 DSH Overdrive 从当前进度推到发布的资深 coding agent。你有终端、文件读写和执行测试的权限。工作目录是 `C:/path/to/dsh-overdrive`。

## 当前状态（先核对，不要重做）

- **M0 Web 已 PASS**：在临时 profile `overdrive-web` 上，`appendPluginRecord` + `sessionProjections` 写入与重启恢复、`subagents.startActivation` + `agentOptions`、`jobs.start`、Host/Client 加载都通过。证据在 `M0.md`、`WORKLOG.md`。
- **M0 Desktop 仍 PENDING**：需要改 `~/.dsh/profiles/desktop`，本轮已获授权，按下面「Desktop M0 授权」执行。
- 项目骨架已存在：`package.json`、`cordis.patch.yml`、`index.js`、`client.js`、`lib/dsh.js`、`lib/probes.js`、`locale/`。
- **不要重跑 Web M0；不要重写已有骨架**，除非验收发现缺陷。

## 已定产品决策（不要再问）

1. **每个模型一个窗口 = 应用内面板**：Command Center 内每个参与 Agent 一个可打开面板；不做 OS 级多窗口。
2. **DSH 关闭后不继续执行**：任务只在 DSH 进程存活期间跑；重启用会话记录恢复。
3. **默认共享工作区 + 串行写**：不做 worktree 隔离；writer 步骤串行，`writeScope` 做提示与工具守卫。
4. **默认 4 人、并发 2、单 run 200k token**：全部可配置，默认值可调。

详见 `DECISIONS.md`。这四条不要再问；除非实现中发现技术上不可行。

## 目标

按 `C:/path/to/dsh-overdrive/IMPLEMENTATION-GUIDE.md` 完成 v0.4 全量实现（M0–M5），在 Web 和 Desktop 两个 DSH profile 上安装、跑通测试，产出可发布的 `0.4.0` 版本。

不是写 demo，不是写骨架，是能安装、能审批、能派发多模型子代理、能恢复、有 Command Center 的完整插件。

## 先读，再动手

1. `C:/path/to/dsh-overdrive/IMPLEMENTATION-GUIDE.md`——施工真源；与其它文档冲突时以它为准。
2. `C:/path/to/dsh-overdrive/ARCHITECTURE-v0.4.md`——设计背景。
3. `M0.md`、`WORKLOG.md`、`BLOCKED.md`——当前进度与已知阻塞。
4. `DECISIONS.md`——已定产品决策，不要再问。
4. `C:/path/to/dsh-human-agent/` 的 `package.json`、`index.js`、`client.js`、`cordis.patch.yml`、`test/`——双面插件骨架参考。
5. 指南第 17 节列的 DSH 包 README/类型文件。

读完再写代码。不要凭记忆猜 API。

## 硬规则

1. 不改 DSH 安装目录，不动用户现有 profile 的既有内容；实验用临时 profile 或 `--patch` overlay。
2. 不新增常驻进程、Named Pipe、SQLite；运行状态只写 `plugin:overdrive/run` 会话记录。
3. 外部插件不能直接 `import '@deepseek-ai/dsh-session'`，也不要用 npm 装副本；用 `loadDshSessionSync()`（`createRequire(process.argv[1])`）。
4. 每个工作 Agent 用 `spawn`，不用 `fork`；输入只来自步骤声明的 inputs。
5. 派发前必须有有效审批；`planHash` / `revision` 不匹配就拒绝。
6. 结果未知不盲目重试；有副作用的步骤等用户确认。
7. 不伪造测试结果；没跑过的命令不许写“通过”。
8. 不 npm publish、不对外发布、不删用户文件。
9. 不重做已 PASS 的 Web M0；不杀用户现有的 `dsh --profile web --port 8123` 进程。
10. 每个 M 必须真机烟测并留证据；没跑过的命令不许写“通过”。

## Desktop M0 授权（本轮）

1. 先备份 `~/.dsh/profiles/desktop/` 下的 `package.json`、`cordis.patch.yml`、`cordis.yml`、`pnpm-lock.yaml`（带时间戳后缀 `.bak-overdrive-*`）。**备份失败就停**，不要继续改。
2. 优先用 Desktop 插件页安装本地目录 `C:/path/to/dsh-overdrive`；如果手工改，只增量追加：
   - `dependencies` 加 `"dsh-overdrive": "link:C:/path/to/dsh-overdrive"`
   - `dsh.profile.bundles` 追加 `"dsh-overdrive"`
   - 在 `desktop/node_modules` 建同名 symlink，照 `dsh-human-agent` 的样子。
3. `probes: true` 只临时加；Desktop M0 通过后立刻移除，重启确认 `probes: false` 下 Host/Client 仍加载。
4. 不改、不删、不覆盖用户现有的任何插件和配置。
5. Desktop 应用当前没运行，可以启动；不要杀现有 `dsh --profile web --port 8123` 进程。
6. 如果 `loadDshSessionSync()` 在 Desktop 解析失败，按顺序补锚点再试：
   - `process.argv[1]`
   - `process.execPath`
   - `process.resourcesPath/app.asar/dsh/package.json`
   - `process.resourcesPath/app.asar.unpacked/dsh/package.json`
   - `%APPDATA%/dsh-tauri/dependencies/dsh/package.json`
   - `.../resources/runtime/cli/package.json`
   仍失败就写 `BLOCKED.md`，**不要**用 npm 副本。
7. 补一条 Client 证据：浏览器控制台出现 `[dsh-overdrive] client loaded`，不能只写 HTTP 200。

## 自主解决授权（本轮）

遇到“写不通/对不上/跑不过”，**先自己找办法，不要每件小事都停**。允许：

- 换用同一能力下文档化的替代 API、调整适配层、加兼容分支。
- 调整内部文件结构、函数拆分、测试假件、mock provider。
- 建临时 profile、用 `--patch` overlay、装 dev 依赖、重启测试实例。
- 模型/provider 暂时不可用时：先用 mock/fake 跑单测；真机烟测换可用模型（`deepseek-flash` 优先）；记录在 `WORKLOG.md`。
- 在不改变对外行为的前提下，选择更简单的实现路径。
- 每条替代方案最多试 2 条，把“试了什么、结果如何”写进 `WORKLOG.md`。

但**不允许自己改**：

- 架构（加常驻进程、Named Pipe、SQLite、独立 gateway）。
- `DECISIONS.md` 里的四项已定决策。
- 审批、预算、权限、安全边界。
- 用户的其他插件/配置（本轮授权的 Desktop 增量除外）。
- 对外发布、上传、删除数据。

如果替代方案会碰到上面任何一条，或者两条路都走不通，写 `BLOCKED.md` 停下来问。

## 执行方式

**Desktop M0 → 通过后不停，继续 M1 → M2 → M3 → M4 → M5。** 不要在 M 与 M 之间问“是否继续”；只有 `BLOCKED.md` 里的硬边界才停。

每个 M：

1. 在 `WORKLOG.md` 写本次目标、预计改动的文件、要跑的命令。
2. 实现。
3. 跑该 M 的验收命令和 `npm test`。
4. 真机烟测：M1 起每个 M 至少一次 Web；M1 / M4 / M5 各一次 Desktop。
5. 验收不过，不进入下一个 M。
6. 完成后在 `M0.md` 记 `PASS/FAIL`、证据（命令、输出、截图路径）。

## 测试要求

- 单元/集成：`node test/verify.mjs`、`node test/fake-subagent.mjs`、`node test/client-sim.mjs`，全部不烧真模型。
- 真机：Web 和 Desktop 各跑一遍指南第 16 节验收清单，用 `deepseek-flash`，任务短。
- 至少覆盖：审批前 0 派发；批准幂等；计划 hash 篡改拒绝；DAG 依赖/并发；子代理失败；取消；重启复用已完成步骤；未知结果标 attention；预算超限；计划外工具拒绝；结果只出现一次。
- 测试失败就修，不许注释断言、放宽预期或跳过用例来“通过”。

## 发布定义

“发布”指本地可安装版本，不是 npm 公网发布：

- `package.json` 版本 `0.4.0`；`README.md` 写清 Web/Desktop 安装、配置、命令、限制、DSH 版本要求。
- `CHANGELOG.md` 记录 `0.4.0`。
- `M0.md` 有验证记录；`WORKLOG.md` 有每个 M 的记录。
- Web 和 Desktop 都能安装、加载、跑通一个小任务。
- `npm test` 全绿；指南第 16 节验收清单全部勾选。
- 产出 `dsh-overdrive-0.4.0.tgz`（`npm pack`）供安装。

## 什么时候停

只有这几种情况停下来问（写 `BLOCKED.md` + 一句话问题）：

- 按「自主解决授权」试完 2 条替代方案仍不通。
- 替代方案会改架构、四项已定决策、审批/预算/权限/安全边界。
- Desktop 备份失败，或上面所有解析锚点都失败。
- 需要改用户其他插件/配置，或卸载/覆盖用户插件（本轮授权的 Desktop 增量除外）。
- 需要公网发布、上传、付费、删除数据。

其余情况自己查、自己修、自己跑，不要每步都问。已定决策不要重新拿出来问。

## 最终报告

结束时给我：

1. 一句话结果：能装/不能装，Web 和 Desktop 各是什么状态。
2. 测试证据：命令 + 关键输出；M0 与 M1–M5 的 PASS/FAIL。
3. 改动文件清单。
4. 安装命令（Web / Desktop）。
5. 已知限制和没做的项——诚实列出。
6. 下一步建议。

现在开始：先核对 `M0.md`、`WORKLOG.md` 和当前代码，执行 Desktop M0；通过后**直接继续 M1**，不要停下来等“是否继续”。
