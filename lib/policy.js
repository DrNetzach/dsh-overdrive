/**
 * Runtime policy enforcement (Section 9.2.4, DECISIONS.md #3 & #4).
 *
 * Re-validates model allowlist, tool allowlist, path boundaries,
 * writer-step classification (for serial writes), token/time budgets,
 * and installs a runtime `tools/execute` waterfall guard scoped strictly
 * to Overdrive-dispatched worker subagents.
 */

import { isAbsolute, relative, resolve } from 'node:path'
import { hasWriteTool, isSafeRelativeScope, modelKey } from './plan.js'
import { totalTokensUsed } from './state.js'
import { safeJoin } from './util.js'

export { hasWriteTool }

const FILE_WRITE_HINTS = ['write', 'edit', 'delete', 'rm', 'patch', 'create', 'move', 'rename']
const READ_ONLY_TOOLS = new Set(['read', 'fs.read', 'read_image', 'glob', 'grep', 'fs.search', 'fs_search', 'list_dir', 'ls'])

const TOOL_ALIASES = {
  'fs.read': ['fs.read', 'read', 'read_image', 'glob', 'grep'],
  read: ['read', 'fs.read', 'read_image'],
  'fs.search': ['fs.search', 'glob', 'grep'],
  'fs.write': ['fs.write', 'write', 'edit', 'str_replace_editor'],
  write: ['write', 'fs.write'],
  'fs.edit': ['fs.edit', 'edit', 'str_replace_editor'],
  edit: ['edit', 'fs.edit'],
  'shell.exec': ['shell.exec', 'bash', 'pwsh'],
}

const WRITE_PATH_ARG_KEYS = [
  'file_path',
  'path',
  'filePath',
  'target_path',
  'targetPath',
  'dest',
  'destination',
  'to',
  'new_path',
  'newPath',
]

export function isWriterStep(step) {
  if (!step) return false
  if (Array.isArray(step.writeScope) && step.writeScope.length > 0) return true
  return hasWriteTool(step.tools)
}

export function isWriteInvocation(toolName, args) {
  const lower = String(toolName ?? '').trim().toLowerCase()
  if (!lower || READ_ONLY_TOOLS.has(lower)) return false
  if (lower === 'str_replace_editor') {
    const cmd = typeof args?.command === 'string' ? args.command.trim().toLowerCase() : ''
    return cmd !== 'view'
  }
  return FILE_WRITE_HINTS.some((hint) => lower.includes(hint))
}

export function isToolInvocationAllowed(toolName, args, stepTools) {
  const name = String(toolName ?? '').trim()
  if (!name) return { ok: false, reason: '工具名为空' }
  const lower = name.toLowerCase()
  const declared = Array.isArray(stepTools) ? stepTools : []

  if (declared.length === 0) {
    return { ok: false, reason: `步骤未授权任何工具，拒绝调用 "${name}"` }
  }

  const expanded = new Set()
  let hasFsRead = false
  for (const t of declared) {
    const trimmed = String(t ?? '').trim()
    if (!trimmed) continue
    const tLower = trimmed.toLowerCase()
    expanded.add(tLower)
    if (tLower === 'fs.read' || tLower === 'read') hasFsRead = true
    const aliases = TOOL_ALIASES[tLower]
    if (aliases) {
      for (const a of aliases) expanded.add(a)
    }
  }

  if (lower === 'str_replace_editor') {
    const cmd = typeof args?.command === 'string' ? args.command.trim().toLowerCase() : ''
    if (cmd === 'view' && (hasFsRead || expanded.has('str_replace_editor'))) {
      return { ok: true }
    }
    if (expanded.has('str_replace_editor')) {
      return { ok: true }
    }
    return {
      ok: false,
      reason: `工具 "${name}" (command=${cmd || 'unknown'}) 不在步骤允许工具列表 [${declared.join(', ')}] 中`,
    }
  }

  if (expanded.has(lower)) {
    return { ok: true }
  }

  return {
    ok: false,
    reason: `工具 "${name}" 不在步骤允许工具列表 [${declared.join(', ')}] 中`,
  }
}

export function extractTargetPathsFromArgs(args) {
  if (!args || typeof args !== 'object') return []
  const found = []
  for (const key of WRITE_PATH_ARG_KEYS) {
    const val = args[key]
    if (typeof val === 'string' && val.trim().length > 0) {
      found.push(val.trim())
    }
  }
  return found
}

function normalizeForCompare(p) {
  const resolved = resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function isPathWithinBase(targetAbs, baseAbs) {
  const normBase = normalizeForCompare(baseAbs)
  const normTarget = normalizeForCompare(targetAbs)
  const rel = relative(normBase, normTarget)
  if (rel === '') return true
  return !rel.startsWith('..') && !isAbsolute(rel)
}

export function createPolicyDeniedError(reason) {
  const err = new Error(`POLICY_DENIED: ${reason}`)
  err.name = 'PolicyDeniedError'
  err.code = 'POLICY_DENIED'
  return err
}

export function evaluateToolExecutionPolicy({ toolName, args, step, workspaceRoot, runDir }) {
  const toolCheck = isToolInvocationAllowed(toolName, args, step?.tools)
  if (!toolCheck.ok) {
    return { ok: false, code: 'POLICY_DENIED', reason: toolCheck.reason }
  }

  if (isWriteInvocation(toolName, args)) {
    const targetPaths = extractTargetPathsFromArgs(args)
    if (targetPaths.length === 0) {
      return {
        ok: false,
        code: 'POLICY_DENIED',
        reason: `写工具 "${toolName}" 缺少可验证的目标路径参数`,
      }
    }

    const allowedRoots = []
    if (runDir && step?.id) {
      try {
        allowedRoots.push(safeJoin(runDir, 'artifacts', step.id))
      } catch {
        // ignore invalid runDir
      }
    }
    if (workspaceRoot) {
      for (const scope of step?.writeScope ?? []) {
        if (!isSafeRelativeScope(scope)) continue
        try {
          allowedRoots.push(safeJoin(workspaceRoot, scope))
        } catch {
          // ignore unsafe scope
        }
      }
    }

    for (const rawPath of targetPaths) {
      const absTarget = workspaceRoot ? resolve(workspaceRoot, rawPath) : resolve(rawPath)
      const withinAny = allowedRoots.some((root) => isPathWithinBase(absTarget, root))
      if (!withinAny) {
        const scopesLabel = (step?.writeScope ?? []).length > 0 ? step.writeScope.join(', ') : '(仅步骤产物目录)'
        return {
          ok: false,
          code: 'POLICY_DENIED',
          reason: `写路径 "${rawPath}" 超出允许范围 writeScope=[${scopesLabel}] 与步骤产物目录`,
        }
      }
    }
  }

  return { ok: true }
}

/**
 * Register a `tools/execute` waterfall guard on the host context.
 * Only intercepts tool calls originating from active Overdrive worker subagents
 * (mapped by child session id); main-session and unrelated subagent calls pass through untouched.
 */
export function installToolExecutionGuard(ctx, runtime) {
  if (typeof ctx?.on !== 'function') return () => {}
  return ctx.on('tools/execute', async (exec, next) => {
    const childSessionId = exec?.agent?.session?.id
    if (!childSessionId) return next()
    const dispatch = runtime?.getActiveDispatch?.(String(childSessionId))
    if (!dispatch) return next()

    const verdict = evaluateToolExecutionPolicy({
      toolName: exec.name,
      args: exec.arguments,
      step: dispatch.step,
      workspaceRoot: dispatch.workspaceRoot,
      runDir: dispatch.runDir,
    })
    if (!verdict.ok) {
      const violation = {
        code: 'POLICY_DENIED',
        tool: String(exec.name ?? ''),
        reason: verdict.reason,
        at: Date.now(),
      }
      dispatch.violations.push(violation)
      ctx.logger?.warn?.(
        `[dsh-overdrive] POLICY_DENIED run=${dispatch.runId} step=${dispatch.step.id} child=${childSessionId} tool=${exec.name}: ${verdict.reason}`,
      )
      dispatch.job?.append?.(
        `[policy] POLICY_DENIED step=${dispatch.step.id} tool=${exec.name}: ${verdict.reason}\n`,
        { channel: 'log' },
      )
      if (typeof dispatch.onViolation === 'function') {
        try {
          dispatch.onViolation(violation)
        } catch {
          // never suppress policy denial
        }
      }
      throw createPolicyDeniedError(verdict.reason)
    }
    return next()
  })
}

export function assertWithinRunDir(targetPath, runDir) {
  // safeJoin throws PATH_OUT_OF_BOUNDS if targetPath escapes runDir
  return safeJoin(runDir, targetPath)
}

export function assertModelAllowed(modelRef, allowedModels) {
  const key = modelKey(modelRef)
  const allowed = new Set((allowedModels ?? []).map(modelKey))
  if (!key || !allowed.has(key)) {
    throw new Error(`POLICY_MODEL_DENIED: 模型 "${key}" 不在已批准的 policy.allowedModels 范围内`)
  }
}

export function assertToolsAllowed(stepTools, allowedTools) {
  const allowed = new Set(allowedTools ?? [])
  for (const t of stepTools ?? []) {
    if (!allowed.has(t)) {
      throw new Error(`POLICY_TOOL_DENIED: 工具 "${t}" 不在已批准的 policy.allowedTools 范围内`)
    }
  }
}

export function assertWriteScopesSafe(writeScope) {
  for (const scope of writeScope ?? []) {
    if (!isSafeRelativeScope(scope)) {
      throw new Error(`POLICY_SCOPE_DENIED: 非法写路径范围 "${scope}"`)
    }
  }
}

export function checkBudget(run, now = Date.now()) {
  const maxTokens = run?.plan?.compute?.maxTokens ?? run?.compute?.intended?.maxTokens ?? 0
  const usedTokens = totalTokensUsed(run)
  if (maxTokens > 0 && usedTokens > maxTokens) {
    return {
      ok: false,
      code: 'BUDGET_EXCEEDED',
      message: `Token 用量 (${usedTokens}) 超出预算上限 (${maxTokens})`,
    }
  }

  const maxWallClockSec = run?.plan?.compute?.maxWallClockSec ?? run?.compute?.intended?.maxWallClockSec ?? 0
  if (maxWallClockSec > 0 && run.startedAt) {
    const elapsedSec = (now - run.startedAt) / 1000
    if (elapsedSec > maxWallClockSec) {
      return {
        ok: false,
        code: 'BUDGET_EXCEEDED',
        message: `运行时间 (${Math.round(elapsedSec)}s) 超出上限 (${maxWallClockSec}s)`,
      }
    }
  }

  return { ok: true }
}

/**
 * Resolve model for a step, falling back via plan.fallbacks if primary is unavailable.
 */
export function resolveStepModel(run, step, availableModelKeys = null) {
  const allowedModels = run.plan?.policy?.allowedModels ?? []
  const candidates = [step.model]

  for (const fb of run.plan?.fallbacks ?? []) {
    if (fb.forStep === step.id) {
      candidates.push({
        provider: fb.provider,
        model: fb.model,
        ...(step.model?.reasoningEffort ? { reasoningEffort: step.model.reasoningEffort } : {}),
      })
    }
  }

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]
    assertModelAllowed(candidate, allowedModels)
    if (!availableModelKeys || availableModelKeys.size === 0) {
      return { model: candidate, usedFallback: i > 0 }
    }
    if (availableModelKeys.has(modelKey(candidate))) {
      return { model: candidate, usedFallback: i > 0 }
    }
  }

  throw new Error(
    `MODEL_UNAVAILABLE: 步骤 "${step.id}" 的主模型及替补模型均不可用 (${candidates.map(modelKey).join(', ')})`,
  )
}
