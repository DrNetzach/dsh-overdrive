/**
 * DSH Overdrive — Host Plugin Entry (v0.4.0).
 *
 * Registers:
 * - Session projection 'overdrive' (single source of truth via plugin:overdrive/run)
 * - System prompt policy section 'overdrive:policy'
 * - 5 tools: overdrive_plan, overdrive_start, overdrive_status, overdrive_report, overdrive_cancel
 * - Slash command: /overdrive (approve | reject | cancel | status | retry | upgrade | list)
 * - Session recovery hook (session/created + existing live sessions)
 * - Optional M0 probes when config.probes === true
 */

import { Config } from './lib/config-schema.js'
import { resolveConfig } from './lib/config.js'
import { registerOverdriveProjection } from './lib/store.js'
import { createRuntime } from './lib/scheduler.js'
import { installToolExecutionGuard } from './lib/policy.js'
import { registerTools } from './lib/tools.js'
import { registerCommands } from './lib/commands.js'
import { recoverSessionRuns } from './lib/recovery.js'
import { registerProbes } from './lib/probes.js'
import { OVERDRIVE_PROJECTION_KEY } from './lib/events.js'

export const name = 'dsh-overdrive'

export { Config }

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

const POLICY_PROMPT = [
  '## DSH Overdrive 多模型编排规则',
  '',
  '当用户要求使用 Overdrive 或提出适合多步骤/多模型分工的复杂任务时：',
  '1. 先确认可用模型（默认可用当前会话的 provider/model，例如 deepseek-official/deepseek-flash 或用户指定模型），然后调用 `overdrive_plan` 提交完整 `planVersion: 1` 计划。',
  '2. 计划结构必须满足：',
  '   - `planVersion`: `1`，`goal` 非空，`completion.criteria` 非空；',
  '   - `steps` 为无环 DAG，**恰好有一个**最终步骤（无其他步骤依赖它）且其 `role` 必须为 `"lead"`；其余所有步骤必须被至少一个下游步骤依赖；',
  '   - `leader` 与每个步骤的 `model` 必须列在 `policy.allowedModels` 中；每个步骤的 `tools` 必须是 `policy.allowedTools` 的子集；',
  '   - 若步骤声明了 `outputs` 但 `tools` 不含写工具（如仅只读或无工具），必须显式设置 `inlineOutput: true`（或为该步骤配置写工具如 `write`/`fs.write`）；',
  '   - `writeScope` 仅允许相对路径且不得包含 `..`；',
  '   - `compute.maxAgents` / `maxConcurrency` / `maxTokens` 不超过系统上限，且各步骤 `maxTokens` 之和 ≤ `compute.maxTokens`（每个子代理含系统提示词与工具声明通常消耗约 15,000–25,000 tokens，建议单步 `maxTokens` ≥ 25,000、总 `compute.maxTokens` ≥ 60,000）；',
  '   - 仅在用户明确要求“极致模式 / extreme”时将 `compute.mode` 设为 `"extreme"`，且计划中必须包含至少一个 `role` 以 `"review"` 开头的评审步骤。',
  '3. 调用 `overdrive_plan` 生成计划卡后，停止并等待用户在计划卡上点击「批准」或执行 `/overdrive approve <runId> <planHash>`；若用户明确要求你立即发起审批，再调用 `overdrive_start`。',
  '4. 禁止绕过 Overdrive 审批自行 spawn 子代理代替计划步骤。',
  '5. 运行期间可用 `overdrive_status` 查询进度，完成后用 `overdrive_report` 汇总交付结果。',
].join('\n')

export function apply(ctx, rawConfig = {}) {
  const config = resolveConfig(rawConfig)

  // 1. Register projection (always registered once)
  registerOverdriveProjection(ctx)

  // 2. Create runtime controller & install runtime tools/execute guard
  const runtime = createRuntime(ctx, config)
  installToolExecutionGuard(ctx, runtime)

  // 3. Register system prompt policy
  if (ctx.systemPrompt?.section) {
    ctx.systemPrompt.section({
      name: 'overdrive:policy',
      order: 600,
      text: POLICY_PROMPT,
      interpolate: false,
    })
  }

  // 4. Register tools & slash commands
  registerTools(ctx, config, runtime)
  registerCommands(ctx, config, runtime)

  // 5. Recovery hooks: new/reopened sessions + already live sessions
  if (typeof ctx.on === 'function') {
    ctx.on('session/created', (session) => {
      try {
        const state = ctx.sessionProjections.stateOf(session, OVERDRIVE_PROJECTION_KEY)
        recoverSessionRuns(ctx, session, state, runtime)
      } catch (err) {
        ctx.logger?.warn?.(`[dsh-overdrive] recovery failed on session/created: ${err?.message ?? err}`)
      }
    })
  }

  try {
    for (const session of ctx.sessions?.list?.() ?? []) {
      const state = ctx.sessionProjections.stateOf(session, OVERDRIVE_PROJECTION_KEY)
      recoverSessionRuns(ctx, session, state, runtime)
    }
  } catch (err) {
    ctx.logger?.warn?.(`[dsh-overdrive] startup recovery scan failed: ${err?.message ?? err}`)
  }

  // 6. Optional M0 probes (only when probes: true; projection is already registered above)
  if (config.probes === true) {
    registerProbes(ctx)
    ctx.logger?.info?.('[dsh-overdrive] M0 probes enabled')
  }

  ctx.logger?.info?.('[dsh-overdrive] loaded')
  return { config, runtime }
}
