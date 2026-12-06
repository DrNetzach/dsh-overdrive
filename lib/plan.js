/**
 * Plan schema validation and normalization (Section 6.1).
 *
 * Enforces all 12 rules:
 * 1. planVersion === 1; goal non-empty <= 2000 chars
 * 2. steps 1..config.maxSteps; unique lowercase [a-z0-9_-] id; valid dependsOn; acyclic
 * 3. Exactly one terminal step (no dependents) with role === 'lead'
 * 4. Every non-terminal step is depended on by at least one step (no dangling steps)
 * 5. leader & every step.model in policy.allowedModels (and in catalog if provided)
 * 6. step.tools subset of policy.allowedTools
 * 7. writeScope entries relative, no '..', not absolute
 * 8. Distinct roles across steps <= compute.maxAgents <= config.maxAgents
 * 9. compute.maxConcurrency <= compute.maxAgents <= config.maxAgents
 * 10. compute.maxTokens <= config.defaultMaxTokens; sum(steps.maxTokens) <= compute.maxTokens
 * 11. compute.mode in ['standard', 'extreme']; extreme requires >= 1 role starting with 'review'
 * 12. fallbacks.forStep exists; fallback model in policy.allowedModels
 */

import { resolveConfig } from './config.js'

const STEP_ID_RE = /^[a-z0-9][a-z0-9_-]*$/
const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+$/
const PLAN_WRITE_TOOL_HINTS = ['write', 'edit', 'delete', 'rm', 'shell', 'bash', 'pwsh', 'exec', 'patch', 'create', 'move', 'rename']
const PLAN_READ_ONLY_TOOLS = new Set(['read', 'fs.read', 'read_image', 'glob', 'grep', 'fs.search', 'fs_search', 'list_dir', 'ls'])

export function hasWriteTool(tools) {
  if (!Array.isArray(tools)) return false
  for (const tool of tools) {
    const lower = String(tool ?? '').trim().toLowerCase()
    if (!lower || PLAN_READ_ONLY_TOOLS.has(lower)) continue
    if (PLAN_WRITE_TOOL_HINTS.some((hint) => lower.includes(hint))) return true
  }
  return false
}

export function modelKey(ref) {
  if (!ref || typeof ref !== 'object') return ''
  return `${String(ref.provider ?? '').trim()}/${String(ref.model ?? '').trim()}`
}

export function isSafeRelativeScope(p) {
  if (typeof p !== 'string') return false
  const trimmed = p.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return false
  if (/^[a-zA-Z]:/.test(trimmed)) return false
  const parts = trimmed.split(/[\\/]+/)
  for (const seg of parts) {
    if (seg === '..') return false
  }
  return true
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function normalizeModelRef(ref) {
  if (!isPlainObject(ref)) return null
  const provider = typeof ref.provider === 'string' ? ref.provider.trim() : ''
  const model = typeof ref.model === 'string' ? ref.model.trim() : ''
  if (!provider || !model) return null
  const out = { provider, model }
  if (typeof ref.reasoningEffort === 'string' && ref.reasoningEffort.trim()) {
    out.reasoningEffort = ref.reasoningEffort.trim()
  }
  if (typeof ref.maxTokens === 'number' && Number.isFinite(ref.maxTokens) && ref.maxTokens > 0) {
    out.maxTokens = Math.floor(ref.maxTokens)
  }
  return out
}

export function normalizePlan(rawPlan, rawConfig = {}) {
  const config = resolveConfig(rawConfig)
  const plan = isPlainObject(rawPlan) ? rawPlan : {}
  const stepsIn = Array.isArray(plan.steps) ? plan.steps : []
  const stepCount = Math.max(1, stepsIn.length)

  const computeIn = isPlainObject(plan.compute) ? plan.compute : {}
  const mode = computeIn.mode === 'extreme' ? 'extreme' : (computeIn.mode ?? 'standard')
  const maxAgents = typeof computeIn.maxAgents === 'number'
    ? Math.floor(computeIn.maxAgents)
    : Math.min(config.maxAgents, stepCount)
  const maxConcurrency = typeof computeIn.maxConcurrency === 'number'
    ? Math.floor(computeIn.maxConcurrency)
    : Math.min(config.maxConcurrency, maxAgents)
  const maxTokens = typeof computeIn.maxTokens === 'number'
    ? Math.floor(computeIn.maxTokens)
    : config.defaultMaxTokens
  const maxWallClockSec = typeof computeIn.maxWallClockSec === 'number'
    ? Math.floor(computeIn.maxWallClockSec)
    : config.defaultMaxWallClockSec

  const defaultStepTokens = Math.max(1000, Math.floor(maxTokens / stepCount))

  const leaderIn = isPlainObject(plan.leader) ? plan.leader : {}
  const leader = {
    role: typeof leaderIn.role === 'string' && leaderIn.role.trim() ? leaderIn.role.trim() : 'lead',
    provider: typeof leaderIn.provider === 'string' ? leaderIn.provider.trim() : '',
    model: typeof leaderIn.model === 'string' ? leaderIn.model.trim() : '',
    ...(typeof leaderIn.reasoningEffort === 'string' && leaderIn.reasoningEffort.trim()
      ? { reasoningEffort: leaderIn.reasoningEffort.trim() }
      : {}),
  }

  const steps = stepsIn.map((s) => {
    const step = isPlainObject(s) ? s : {}
    const retryIn = isPlainObject(step.retry) ? step.retry : {}
    const rawOutputs = Array.isArray(step.outputs) ? step.outputs : []
    const outputs = rawOutputs.length > 0
      ? rawOutputs.map((o) => ({
          name: typeof o?.name === 'string' ? o.name.trim() : '',
          mediaType: typeof o?.mediaType === 'string' && o.mediaType.trim()
            ? o.mediaType.trim()
            : 'text/markdown',
        }))
      : [{ name: 'output.md', mediaType: 'text/markdown' }]

    const inputs = Array.isArray(step.inputs)
      ? step.inputs.map((inp) => ({
          kind: typeof inp?.kind === 'string' ? inp.kind.trim() : 'text',
          ref: typeof inp?.ref === 'string' ? inp.ref.trim() : '',
          description: typeof inp?.description === 'string' ? inp.description.trim() : '',
        }))
      : []

    const normalizedModel = normalizeModelRef(step.model) ?? {
      provider: typeof step.model?.provider === 'string' ? step.model.provider.trim() : '',
      model: typeof step.model?.model === 'string' ? step.model.model.trim() : '',
    }

    return {
      id: typeof step.id === 'string' ? step.id.trim() : '',
      title: typeof step.title === 'string' ? step.title.trim() : '',
      role: typeof step.role === 'string' ? step.role.trim() : '',
      model: normalizedModel,
      instruction: typeof step.instruction === 'string' ? step.instruction.trim() : '',
      inputs,
      dependsOn: Array.isArray(step.dependsOn)
        ? step.dependsOn.map((d) => String(d ?? '').trim()).filter(Boolean)
        : [],
      outputs,
      ...(step.inlineOutput === true ? { inlineOutput: true } : {}),
      tools: Array.isArray(step.tools)
        ? step.tools.map((t) => String(t ?? '').trim()).filter(Boolean)
        : [],
      writeScope: Array.isArray(step.writeScope)
        ? step.writeScope.map((w) => String(w ?? '').trim())
        : [],
      maxTokens: typeof step.maxTokens === 'number' && Number.isFinite(step.maxTokens)
        ? Math.floor(step.maxTokens)
        : defaultStepTokens,
      timeoutSec: typeof step.timeoutSec === 'number' && Number.isFinite(step.timeoutSec)
        ? Math.floor(step.timeoutSec)
        : 600,
      retry: {
        maxAttempts: typeof retryIn.maxAttempts === 'number' && Number.isFinite(retryIn.maxAttempts)
          ? Math.max(1, Math.floor(retryIn.maxAttempts))
          : 1,
        onlyIfReadOnly: retryIn.onlyIfReadOnly !== false,
      },
    }
  })

  const policyIn = isPlainObject(plan.policy) ? plan.policy : {}
  const allowedModels = Array.isArray(policyIn.allowedModels)
    ? policyIn.allowedModels.map((m) => ({
        provider: typeof m?.provider === 'string' ? m.provider.trim() : '',
        model: typeof m?.model === 'string' ? m.model.trim() : '',
      }))
    : []
  const allowedTools = Array.isArray(policyIn.allowedTools)
    ? policyIn.allowedTools.map((t) => String(t ?? '').trim()).filter(Boolean)
    : []

  const fallbacks = Array.isArray(plan.fallbacks)
    ? plan.fallbacks.map((fb) => ({
        forStep: typeof fb?.forStep === 'string' ? fb.forStep.trim() : '',
        provider: typeof fb?.provider === 'string' ? fb.provider.trim() : '',
        model: typeof fb?.model === 'string' ? fb.model.trim() : '',
      }))
    : []

  const completionIn = isPlainObject(plan.completion) ? plan.completion : {}

  return {
    planVersion: plan.planVersion,
    goal: typeof plan.goal === 'string' ? plan.goal.trim() : '',
    leader,
    steps,
    compute: {
      mode,
      maxAgents,
      maxConcurrency,
      maxTokens,
      maxWallClockSec,
    },
    policy: {
      allowedModels,
      allowedTools,
      workspace: typeof policyIn.workspace === 'string' && policyIn.workspace.trim()
        ? policyIn.workspace.trim()
        : '.',
    },
    completion: {
      criteria: typeof completionIn.criteria === 'string' ? completionIn.criteria.trim() : '',
    },
    fallbacks,
  }
}

function detectCycle(steps) {
  const byId = new Map(steps.map((s) => [s.id, s]))
  const state = new Map() // 0=unvisited, 1=visiting, 2=visited
  const visit = (id) => {
    const st = state.get(id) ?? 0
    if (st === 1) return true
    if (st === 2) return false
    state.set(id, 1)
    const step = byId.get(id)
    if (step) {
      for (const dep of step.dependsOn) {
        if (byId.has(dep) && visit(dep)) return true
      }
    }
    state.set(id, 2)
    return false
  }
  for (const s of steps) {
    if (visit(s.id)) return true
  }
  return false
}

/**
 * Validate a plan against config and optional LLM model catalog.
 * @param {object} rawPlan
 * @param {object} [rawConfig]
 * @param {Array<{provider: string, id: string}>} [catalog]
 * @returns {{ ok: true, plan: object } | { ok: false, errors: string[] }}
 */
export function validatePlan(rawPlan, rawConfig = {}, catalog = null) {
  const config = resolveConfig(rawConfig)
  const errors = []

  if (!isPlainObject(rawPlan)) {
    return { ok: false, errors: ['计划必须是 JSON 对象。'] }
  }

  const plan = normalizePlan(rawPlan, config)

  // Rule 1: planVersion & goal
  if (plan.planVersion !== 1) {
    errors.push(`planVersion 必须为 1，当前为 ${JSON.stringify(plan.planVersion)}。`)
  }
  if (!plan.goal) {
    errors.push('goal 不能为空。')
  } else if (plan.goal.length > 2000) {
    errors.push(`goal 长度不能超过 2000 字符（当前 ${plan.goal.length}）。`)
  }

  if (!plan.completion.criteria) {
    errors.push('completion.criteria（完成条件）不能为空。')
  }

  // Rule 2: steps count, unique ids, dependsOn, acyclic
  if (plan.steps.length < 1 || plan.steps.length > config.maxSteps) {
    errors.push(`steps 数量必须在 1 到 ${config.maxSteps} 之间（当前 ${plan.steps.length}）。`)
  }

  const idSet = new Set()
  for (let i = 0; i < plan.steps.length; i++) {
    const s = plan.steps[i]
    if (!s.id || !STEP_ID_RE.test(s.id)) {
      errors.push(`步骤 #${i + 1} 的 id "${s.id}" 无效（必须为小写字母/数字开头，仅含 [a-z0-9_-]）。`)
    } else if (idSet.has(s.id)) {
      errors.push(`步骤 id "${s.id}" 重复。`)
    } else {
      idSet.add(s.id)
    }
    if (!s.title) errors.push(`步骤 "${s.id || i + 1}" 缺少 title。`)
    if (!s.role) errors.push(`步骤 "${s.id || i + 1}" 缺少 role。`)
    if (!s.instruction) errors.push(`步骤 "${s.id || i + 1}" 缺少 instruction。`)
    if (!s.model.provider || !s.model.model) {
      errors.push(`步骤 "${s.id || i + 1}" 必须指定有效的 model.provider 和 model.model。`)
    }
    if (!Number.isFinite(s.maxTokens) || s.maxTokens <= 0) {
      errors.push(`步骤 "${s.id || i + 1}" 的 maxTokens 必须为正整数。`)
    }
    if (!Number.isFinite(s.timeoutSec) || s.timeoutSec < 10 || s.timeoutSec > config.defaultMaxWallClockSec) {
      errors.push(`步骤 "${s.id || i + 1}" 的 timeoutSec 必须在 10 到 ${config.defaultMaxWallClockSec} 秒之间。`)
    }
    for (const out of s.outputs) {
      if (!out.name || !SAFE_FILENAME_RE.test(out.name) || out.name === '.' || out.name === '..') {
        errors.push(`步骤 "${s.id || i + 1}" 的输出文件名 "${out.name}" 无效（仅允许单层安全文件名）。`)
      }
    }
  }

  for (const s of plan.steps) {
    for (const dep of s.dependsOn) {
      if (dep === s.id) {
        errors.push(`步骤 "${s.id}" 不能依赖自身。`)
      } else if (!idSet.has(dep)) {
        errors.push(`步骤 "${s.id}" 依赖不存在的步骤 "${dep}"。`)
      }
    }
  }

  if (plan.steps.length > 0 && detectCycle(plan.steps)) {
    errors.push('步骤依赖图存在环（必须为 DAG）。')
  }

  // Rule 3 & Rule 4: exactly one terminal step with role === 'lead'; no dangling steps
  if (plan.steps.length > 0) {
    const dependedOn = new Set()
    for (const s of plan.steps) {
      for (const dep of s.dependsOn) {
        if (idSet.has(dep)) dependedOn.add(dep)
      }
    }
    const terminals = plan.steps.filter((s) => !dependedOn.has(s.id))
    if (terminals.length !== 1) {
      const names = terminals.map((t) => t.id || '(unnamed)').join(', ')
      errors.push(
        `计划必须恰好有一个最终步骤（没有其他步骤依赖它），当前有 ${terminals.length} 个：[${names}]。所有非最终步骤必须被至少一个下游步骤依赖。`,
      )
    } else if (terminals[0].role !== 'lead') {
      errors.push(`最终步骤 "${terminals[0].id}" 的 role 必须为 "lead"（当前为 "${terminals[0].role}"）。`)
    } else if (modelKey(terminals[0].model) !== modelKey(plan.leader)) {
      errors.push('最终交付步骤的模型必须与计划主管一致。')
    }
  }

  // Rule 5: allowedModels & catalog
  if (!plan.leader.provider || !plan.leader.model) {
    errors.push('leader 必须指定 provider 和 model。')
  }
  if (plan.policy.allowedModels.length === 0) {
    errors.push('policy.allowedModels 不能为空。')
  }
  const allowedModelSet = new Set()
  for (const m of plan.policy.allowedModels) {
    if (!m.provider || !m.model) {
      errors.push('policy.allowedModels 中每一项都必须包含非空 provider 和 model。')
    } else {
      allowedModelSet.add(modelKey(m))
    }
  }

  if (plan.leader.provider && plan.leader.model && !allowedModelSet.has(modelKey(plan.leader))) {
    errors.push(`leader 模型 "${modelKey(plan.leader)}" 不在 policy.allowedModels 中。`)
  }
  for (const s of plan.steps) {
    if (s.model.provider && s.model.model && !allowedModelSet.has(modelKey(s.model))) {
      errors.push(`步骤 "${s.id}" 的模型 "${modelKey(s.model)}" 不在 policy.allowedModels 中。`)
    }
  }

  if (Array.isArray(catalog) && catalog.length > 0) {
    const catalogSet = new Set(catalog.map((m) => `${m.provider}/${m.id}`))
    for (const key of allowedModelSet) {
      if (!catalogSet.has(key)) {
        errors.push(`允许模型 "${key}" 不在当前 DSH 模型目录中。`)
      }
    }
  }

  // Rule 6: step.tools subset of policy.allowedTools
  const allowedToolSet = new Set(plan.policy.allowedTools)
  for (const s of plan.steps) {
    for (const t of s.tools) {
      if (!allowedToolSet.has(t)) {
        errors.push(`步骤 "${s.id}" 请求了未在 policy.allowedTools 中声明的工具 "${t}"。`)
      }
    }
    if (s.outputs.length > 0 && !hasWriteTool(s.tools) && s.inlineOutput !== true) {
      errors.push(
        `步骤 "${s.id}" 声明了输出文件但 tools 中没有写工具；请补充写工具（如 "write"/"fs.write"），或显式设置 inlineOutput: true 由调度器落盘。`,
      )
    }
  }

  // Rule 7: writeScope paths relative, no '..', not absolute
  for (const s of plan.steps) {
    for (const scope of s.writeScope) {
      if (!isSafeRelativeScope(scope)) {
        errors.push(`步骤 "${s.id}" 的 writeScope "${scope}" 非法（必须为相对路径且不含 ".."）。`)
      }
    }
  }

  // Rule 8 & Rule 9: agent counts & concurrency
  const distinctRoles = new Set(plan.steps.map((s) => s.role).filter(Boolean))
  if (plan.compute.maxAgents < 1 || plan.compute.maxAgents > config.maxAgents) {
    errors.push(`compute.maxAgents (${plan.compute.maxAgents}) 超出上限 ${config.maxAgents}。`)
  }
  if (distinctRoles.size > plan.compute.maxAgents || distinctRoles.size > config.maxAgents) {
    errors.push(
      `步骤涉及的不同角色数 (${distinctRoles.size}) 超过 compute.maxAgents (${plan.compute.maxAgents}) 或系统上限 (${config.maxAgents})。`,
    )
  }
  if (plan.compute.maxConcurrency < 1 || plan.compute.maxConcurrency > plan.compute.maxAgents) {
    errors.push(
      `compute.maxConcurrency (${plan.compute.maxConcurrency}) 必须在 1 到 compute.maxAgents (${plan.compute.maxAgents}) 之间。`,
    )
  }
  if (plan.compute.maxConcurrency > config.maxConcurrency) {
    errors.push(
      `compute.maxConcurrency (${plan.compute.maxConcurrency}) 超出系统上限 ${config.maxConcurrency}。`,
    )
  }

  // Rule 10: token budget
  if (plan.compute.maxTokens < 1 || plan.compute.maxTokens > config.defaultMaxTokens) {
    errors.push(
      `compute.maxTokens (${plan.compute.maxTokens}) 超出系统上限 ${config.defaultMaxTokens}。`,
    )
  }
  const totalStepTokens = plan.steps.reduce((sum, s) => sum + (Number.isFinite(s.maxTokens) ? s.maxTokens : 0), 0)
  if (totalStepTokens > plan.compute.maxTokens) {
    errors.push(
      `各步骤 maxTokens 之和 (${totalStepTokens}) 超过 compute.maxTokens (${plan.compute.maxTokens})。`,
    )
  }
  if (plan.compute.maxWallClockSec < 30 || plan.compute.maxWallClockSec > config.defaultMaxWallClockSec) {
    errors.push(
      `compute.maxWallClockSec (${plan.compute.maxWallClockSec}) 必须在 30 到 ${config.defaultMaxWallClockSec} 秒之间。`,
    )
  }

  // Rule 11: compute.mode
  if (plan.compute.mode !== 'standard' && plan.compute.mode !== 'extreme') {
    errors.push(`compute.mode 必须为 "standard" 或 "extreme"（当前为 ${JSON.stringify(plan.compute.mode)}）。`)
  } else if (plan.compute.mode === 'extreme') {
    const hasReviewer = plan.steps.some((s) => s.role.toLowerCase().startsWith('review'))
    if (!hasReviewer) {
      errors.push('极致模式 (extreme) 必须包含至少一个 role 以 "review" 开头的评审步骤。')
    }
  }

  // Rule 12: fallbacks
  for (const fb of plan.fallbacks) {
    if (!fb.forStep || !idSet.has(fb.forStep)) {
      errors.push(`fallbacks 中的 forStep "${fb.forStep}" 不存在。`)
    }
    if (!fb.provider || !fb.model) {
      errors.push(`fallbacks 中步骤 "${fb.forStep}" 缺少替补 provider/model。`)
    } else if (!allowedModelSet.has(modelKey(fb))) {
      errors.push(`fallbacks 中替补模型 "${modelKey(fb)}" 不在 policy.allowedModels 中。`)
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }
  return { ok: true, plan }
}

/**
 * Find the single terminal step (role === 'lead') of a valid plan.
 */
export function getFinalStep(plan) {
  const dependedOn = new Set()
  for (const s of plan.steps) {
    for (const dep of s.dependsOn) dependedOn.add(dep)
  }
  return plan.steps.find((s) => !dependedOn.has(s.id)) ?? plan.steps[plan.steps.length - 1]
}
