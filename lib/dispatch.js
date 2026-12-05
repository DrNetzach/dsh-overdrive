/**
 * Subagent dispatch via ctx.subagents.startActivation (Section 5.5, 9.2.2).
 *
 * Uses provider: 'spawn' (fresh isolated context), delivery: 'caller',
 * explicit agentOptions (provider/model/reasoningEffort/maxTokens),
 * verifies stopReason === 'completed', validates/materializes step outputs,
 * and ALWAYS disposes the activation in finally.
 */

import { readFile, stat } from 'node:fs/promises'
import { newArtifactId, newDispatchId } from './ids.js'
import { buildStepPrompt, resolveStepInputs } from './context.js'
import {
  assertModelAllowed,
  assertToolsAllowed,
  assertWriteScopesSafe,
  createPolicyDeniedError,
  resolveStepModel,
} from './policy.js'
import {
  extractText,
  fileExists,
  getRunDir,
  safeJoin,
  sha256File,
  toPosixRel,
  writeFileAtomic,
} from './util.js'

function isTextMediaType(mediaType = '') {
  const m = String(mediaType).toLowerCase()
  return m.startsWith('text/') || m === 'application/json' || m === 'application/yaml' || m === 'application/xml'
}

const META_PREAMBLE_RE =
  /(?:由于本步骤|权限范围|没有写(?:文件|入)?(?:的)?权限|无写(?:文件|入)?权限|无法(?:直接)?写(?:入)?文件|受\s*`?tools\s*=|按任务允许的另一种方式|直接返回交付内容|即为\s*`?[\w.-]+`?\s*的内容|I\s+(?:do not|don't|cannot|can't)\s+(?:have\s+)?(?:write\s+permission|write\s+files?)|restricted\s+to\s+read-only|returning\s+the\s+(?:deliverable|file)\s+content\s+directly)/i

const META_FOOTER_RE =
  /^(?:摘要\s*[（(]?\s*(?:≤|<=)?\s*\d*\s*字符?\s*[)）]?\s*[：:]|总结说明\s*[：:]|注\s*[：:].*(?:权限|tools=|写操作|写文件)|受\s*`?tools\s*=.*限制|Summary\s*\(\s*<=\s*\d+[^)]*\)\s*:|Note\s*:.*(?:permission|read-only|write\s+tool|cannot\s+write))/i

/**
 * Strip model meta-commentary (permission apologies, inline-fallback preambles,
 * trailing summary footers, and single outer markdown fences) from inline step output.
 */
export function cleanInlineOutput(rawText) {
  const original = String(rawText ?? '').trim()
  if (!original) return ''

  let text = original.replace(/\r\n/g, '\n')

  // 1. Split into paragraphs separated by blank lines and drop leading meta preambles
  const paragraphs = text.split(/\n{2,}/)
  while (paragraphs.length > 1) {
    const head = paragraphs[0].trim()
    if (!head || META_PREAMBLE_RE.test(head)) {
      paragraphs.shift()
    } else {
      break
    }
  }

  // 2. Drop trailing meta footers (e.g. "摘要（≤500 字符）：..." or permission disclaimers)
  while (paragraphs.length > 1) {
    const tail = paragraphs[paragraphs.length - 1].trim()
    if (!tail || META_FOOTER_RE.test(tail) || META_PREAMBLE_RE.test(tail)) {
      paragraphs.pop()
    } else {
      break
    }
  }

  text = paragraphs.join('\n\n').trim()

  // 3. Also handle single-newline leading meta line before a fenced block or heading
  const lines = text.split('\n')
  if (lines.length > 1 && META_PREAMBLE_RE.test(lines[0].trim())) {
    lines.shift()
    text = lines.join('\n').trim()
  }

  // 4. Unwrap a single outer markdown/text code fence if the entire remaining body is fenced
  const fenceMatch = /^```(?:markdown|md|txt|text)?\n([\s\S]*?)\n```$/i.exec(text)
  if (fenceMatch && !fenceMatch[1].includes('\n```')) {
    text = fenceMatch[1].trim()
  }

  return text || original
}

function readTokenUsageBuckets(proj) {
  if (!proj || typeof proj !== 'object') return null
  const totals = proj.totals && typeof proj.totals === 'object' ? proj.totals : proj
  const uncached = Number(totals.uncachedInputTokens ?? 0) || 0
  const cacheRead = Number(totals.cacheReadTokens ?? 0) || 0
  const cacheWrite = Number(totals.cacheWriteTokens ?? 0) || 0
  const output = Number(totals.outputTokens ?? 0) || 0
  const tokensIn = uncached + cacheRead + cacheWrite
  const tokensOut = output
  if (tokensIn > 0 || tokensOut > 0) {
    return { tokensIn, tokensOut }
  }
  return null
}

function sumUsageFromEvents(events) {
  if (!Array.isArray(events) || events.length === 0) return null
  let tokensIn = 0
  let tokensOut = 0
  let lastKey = null
  let lastIn = 0
  let lastOut = 0

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue
    if (ev.type === 'llm/retry-started') {
      const key = `${ev.data?.turn}:${ev.data?.step}`
      if (lastKey === key) {
        lastKey = null
        lastIn = 0
        lastOut = 0
      }
      continue
    }
    if (ev.type !== 'assistant/message' && ev.type !== 'assistant/attempt') continue
    let sample = ev.data?.usage
    if (!sample && Array.isArray(ev.data?.stream)) {
      for (let i = ev.data.stream.length - 1; i >= 0; i--) {
        const chunk = ev.data.stream[i]
        if (chunk && chunk.type === 'usage' && chunk.usage) {
          sample = chunk.usage
          break
        }
      }
    }
    if (!sample || typeof sample !== 'object') continue
    const curIn =
      (Number(sample.inputTokens ?? sample.promptTokens ?? sample.input_tokens ?? 0) || 0)
      + (Number(sample.cacheReadTokens ?? sample.cache_read_input_tokens ?? 0) || 0)
      + (Number(sample.cacheWriteTokens ?? sample.cache_creation_input_tokens ?? 0) || 0)
    const curOut = Number(sample.outputTokens ?? sample.completionTokens ?? sample.output_tokens ?? 0) || 0
    const hasTurnStep = ev.data?.turn !== undefined && ev.data?.step !== undefined
    const key = hasTurnStep ? `${ev.data.turn}:${ev.data.step}` : null
    if (key !== null && key === lastKey) {
      tokensIn = tokensIn - lastIn + curIn
      tokensOut = tokensOut - lastOut + curOut
    } else {
      tokensIn += curIn
      tokensOut += curOut
    }
    lastKey = key
    lastIn = curIn
    lastOut = curOut
  }

  if (tokensIn > 0 || tokensOut > 0) {
    return { tokensIn, tokensOut }
  }
  return null
}

export async function extractUsage(result, ctx, childId) {
  // 1. Primary (real DSH): read live child session's 'tokenUsage' projection (dsh-token-meter)
  try {
    const child = childId ? ctx?.sessions?.get?.(childId) : null
    if (child && ctx?.sessionProjections?.stateOf) {
      const proj = ctx.sessionProjections.stateOf(child, 'tokenUsage')
      const fromProj = readTokenUsageBuckets(proj)
      if (fromProj) return fromProj
    }
  } catch {
    // tokenUsage projection may be absent in minimal environments
  }

  // 2. Fallback: query child session via ctx.sessionQuery (cold/already-detached child
  //    or environments without tokenUsage projection, folding assistant/message usage)
  try {
    const sessionQuery = ctx?.get?.('sessionQuery') ?? ctx?.sessionQuery
    if (childId && sessionQuery) {
      if (typeof sessionQuery.observeSession === 'function') {
        const obs = await sessionQuery.observeSession(childId, { projectionMode: 'all' })
        try {
          const fromObsProj = readTokenUsageBuckets(obs?.projections?.tokenUsage)
          if (fromObsProj) return fromObsProj
          const fromObsEvents = sumUsageFromEvents(obs?.events)
          if (fromObsEvents) return fromObsEvents
        } finally {
          if (typeof obs?.[Symbol.dispose] === 'function') {
            obs[Symbol.dispose]()
          } else if (typeof obs?.dispose === 'function') {
            obs.dispose()
          }
        }
      } else if (typeof sessionQuery.readSession === 'function') {
        const snap = await sessionQuery.readSession(childId)
        const fromSnapEvents = sumUsageFromEvents(snap?.events)
        if (fromSnapEvents) return fromSnapEvents
      }
    }
  } catch {
    // ignore query errors and fall through
  }

  // 3. Direct result.usage (unit-test fakes or future SubagentResult extension)
  const u = result?.usage
  if (u && typeof u === 'object') {
    const tokensIn =
      (Number(u.tokensIn ?? u.inputTokens ?? u.promptTokens ?? u.input_tokens ?? 0) || 0)
      + (Number(u.cacheReadTokens ?? 0) || 0)
      + (Number(u.cacheWriteTokens ?? 0) || 0)
    const tokensOut = Number(u.tokensOut ?? u.outputTokens ?? u.completionTokens ?? u.output_tokens ?? 0) || 0
    if (tokensIn > 0 || tokensOut > 0) {
      return { tokensIn, tokensOut }
    }
  }

  return { tokensIn: 0, tokensOut: 0 }
}

async function queryAvailableModelKeys(ctx) {
  const keys = new Set()
  try {
    const providers = ctx.llm?.listProviders?.() ?? []
    for (const p of providers) {
      const models = (await ctx.llm?.listModels?.(p.id)) ?? []
      for (const m of models) {
        keys.add(`${m.provider ?? p.id}/${m.id}`)
      }
    }
  } catch {
    // Empty set means skip catalog filter (allowlist still strictly checked)
  }
  return keys
}

export async function dispatchStep(ctx, {
  session,
  agent,
  run,
  step,
  workspaceRoot,
  config,
  signal,
  job,
  runtime,
  onDispatched,
  onPolicyViolation,
}) {
  // Policy re-checks before any activation
  assertToolsAllowed(step.tools, run.plan.policy.allowedTools)
  assertWriteScopesSafe(step.writeScope)

  const availableKeys = await queryAvailableModelKeys(ctx)
  const { model: chosenModel, usedFallback } = resolveStepModel(run, step, availableKeys)
  assertModelAllowed(chosenModel, run.plan.policy.allowedModels)

  const resolvedInputs = await resolveStepInputs(run, step, workspaceRoot, config)
  const prompt = buildStepPrompt(run, step, resolvedInputs, workspaceRoot)

  const dispatchId = newDispatchId()
  const parentAgent = agent || ctx.agents?.get?.(session.id)
  if (!parentAgent) {
    throw new Error(`PARENT_AGENT_MISSING: 无法找到会话 ${session.id} 的 live Agent`)
  }

  const timeoutMs = Math.max(1000, (step.timeoutSec ?? 600) * 1000)
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal

  const agentOptions = {
    provider: chosenModel.provider,
    model: chosenModel.model,
    ...(chosenModel.reasoningEffort ? { reasoningEffort: chosenModel.reasoningEffort } : {}),
    ...(chosenModel.maxTokens ? { maxTokens: chosenModel.maxTokens } : {}),
  }

  job?.append?.(
    `[dispatch] step=${step.id} role=${step.role} model=${chosenModel.provider}/${chosenModel.model}${usedFallback ? ' (fallback)' : ''}\n`,
    { channel: 'log' },
  )

  const runDir = getRunDir(workspaceRoot, run.runId)
  const activation = await ctx.subagents.startActivation({
    provider: 'spawn',
    label: `${step.role}:${step.id}`,
    request: {
      parent: parentAgent,
      cwd: workspaceRoot,
      prompt: [{ type: 'text', text: prompt }],
      agentOptions,
    },
    signal: combinedSignal,
    delivery: 'caller',
  })

  const childSessionId = String(activation.childId)
  const guardEntry = {
    runId: run.runId,
    step,
    workspaceRoot,
    runDir,
    job,
    violations: [],
    onViolation: onPolicyViolation,
  }
  runtime?.registerActiveDispatch?.(childSessionId, guardEntry)

  if (typeof onDispatched === 'function') {
    onDispatched({
      dispatchId,
      agentId: childSessionId,
      model: chosenModel,
      promptPreview: prompt.slice(0, 2000),
    })
  }

  try {
    const result = await activation.result
    const usage = await extractUsage(result, ctx, activation.childId)

    // Enforce runtime tool/writeScope policy violations: never let a step silently succeed
    if (guardEntry.violations.length > 0) {
      const first = guardEntry.violations[0]
      const err = createPolicyDeniedError(
        `步骤 "${step.id}" 触发运行时策略拦截 (${guardEntry.violations.length} 次): ${first.reason}`,
      )
      err.usage = usage
      err.violations = [...guardEntry.violations]
      throw err
    }

    if (!result || result.stopReason !== 'completed') {
      const reason = result?.stopReason ?? 'unknown'
      const diag = result?.diagnostic ? ` (${result.diagnostic})` : ''
      const err = new Error(`STEP_FAILED:${reason}${diag}`)
      err.code = reason === 'aborted' ? 'STEP_ABORTED' : 'STEP_FAILED'
      err.stopReason = reason
      err.usage = usage
      throw err
    }

    const text = extractText(result.output)
    const cleanedInline = cleanInlineOutput(text)

    // Validate & materialize declared outputs under <runDir>/artifacts/<stepId>/
    const outputs = []
    let materializedInline = false
    for (const outDef of step.outputs ?? []) {
      const absPath = safeJoin(runDir, 'artifacts', step.id, outDef.name)
      const exists = await fileExists(absPath)
      if (!exists) {
        if (isTextMediaType(outDef.mediaType) && cleanedInline.length > 0) {
          await writeFileAtomic(absPath, cleanedInline)
          materializedInline = true
        } else {
          const err = new Error(`OUTPUT_MISSING: 步骤 "${step.id}" 未生成声明的输出文件 "${outDef.name}"`)
          err.code = 'OUTPUT_MISSING'
          throw err
        }
      }
      const info = await stat(absPath)
      const sha256 = await sha256File(absPath)
      const relPath = toPosixRel(workspaceRoot, absPath)
      const artifact = {
        artifactId: newArtifactId(),
        stepId: step.id,
        name: outDef.name,
        path: relPath,
        sha256,
        bytes: info.size,
        mediaType: outDef.mediaType || 'text/markdown',
      }
      if (isTextMediaType(artifact.mediaType) && info.size <= (config?.artifactInlineBytes ?? 16384)) {
        try {
          artifact.inline = await readFile(absPath, 'utf8')
        } catch {
          // omit inline if unreadable
        }
      }
      outputs.push(artifact)
    }

    const effectiveText = materializedInline ? cleanedInline : text
    return {
      dispatchId,
      agentId: String(activation.childId),
      model: chosenModel,
      usedFallback,
      text: effectiveText,
      summary: effectiveText.slice(0, 500),
      outputs,
      usage,
      promptPreview: prompt.slice(0, 2000),
    }
  } finally {
    await activation.dispose().catch(() => {})
    runtime?.unregisterActiveDispatch?.(childSessionId)
  }
}
