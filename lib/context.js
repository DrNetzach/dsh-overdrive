/**
 * Isolated prompt assembly & artifact path resolution (Hard Rule 4, Section 9.2.3).
 *
 * Each worker subagent receives ONLY:
 * - Role, runId, goal, step title & instruction
 * - Explicitly declared inputs (truncated to maxInputChars)
 * - Expected output paths under <runDir>/artifacts/<stepId>/
 * - Tool & writeScope constraints
 *
 * NEVER includes parent session history or unrelated steps' outputs.
 */

import { readFile } from 'node:fs/promises'
import { hasWriteTool } from './plan.js'
import { getRunDir, safeJoin, toPosixRel, truncateText } from './util.js'

export async function resolveStepInputs(run, step, workspaceRoot, config) {
  const maxChars = config?.maxInputChars ?? 20000
  const resolved = []
  const declaredDeps = new Set(step.dependsOn ?? [])
  const seenRefs = new Set()

  // 1. Explicitly declared inputs
  for (const inp of step.inputs ?? []) {
    const kind = inp.kind || 'text'
    const ref = inp.ref || ''
    const description = inp.description || ref || kind

    if (kind === 'artifact') {
      // ref may be "<stepId>" or "<stepId>/<filename>"
      const [depId, fileName] = ref.split('/')
      if (!declaredDeps.has(depId)) {
        // Hard isolation: cannot pull outputs from non-dependency steps
        resolved.push({
          description,
          ref,
          path: null,
          content: `[skipped: "${depId}" is not in dependsOn]`,
        })
        continue
      }
      const depState = run.steps?.[depId]
      const depOutputs = depState?.outputs ?? []
      const matching = fileName
        ? depOutputs.filter((o) => o.name === fileName)
        : depOutputs

      if (matching.length === 0) {
        resolved.push({
          description,
          ref,
          path: null,
          content: depState?.summary ? truncateText(depState.summary, maxChars) : '(no output)',
        })
      } else {
        for (const out of matching) {
          seenRefs.add(`${depId}/${out.name}`)
          let content = out.inline
          if (content == null && out.path && workspaceRoot) {
            try {
              const abs = safeJoin(workspaceRoot, out.path)
              content = await readFile(abs, 'utf8')
            } catch {
              content = `read the file at ${out.path}`
            }
          }
          resolved.push({
            description: `${description} [${depId}/${out.name}]`,
            ref: `${depId}/${out.name}`,
            path: out.path ?? null,
            content: truncateText(content ?? `read the file at ${out.path}`, maxChars),
          })
        }
      }
    } else if (kind === 'file' && ref && workspaceRoot) {
      try {
        const abs = safeJoin(workspaceRoot, ref)
        const text = await readFile(abs, 'utf8')
        resolved.push({
          description,
          ref,
          path: ref,
          content: truncateText(text, maxChars),
        })
      } catch {
        resolved.push({
          description,
          ref,
          path: ref,
          content: `read the file at ${ref}`,
        })
      }
    } else {
      resolved.push({
        description,
        ref,
        path: null,
        content: truncateText(inp.description || ref, maxChars),
      })
    }
  }

  // 2. Automatically include declared dependency outputs if step.inputs didn't enumerate them
  for (const depId of step.dependsOn ?? []) {
    const depState = run.steps?.[depId]
    for (const out of depState?.outputs ?? []) {
      const key = `${depId}/${out.name}`
      if (seenRefs.has(key)) continue
      seenRefs.add(key)
      let content = out.inline
      if (content == null && out.path && workspaceRoot) {
        try {
          const abs = safeJoin(workspaceRoot, out.path)
          content = await readFile(abs, 'utf8')
        } catch {
          content = `read the file at ${out.path}`
        }
      }
      resolved.push({
        description: `Dependency output from step "${depId}" (${out.name})`,
        ref: key,
        path: out.path ?? null,
        content: truncateText(content ?? `read the file at ${out.path}`, maxChars),
      })
    }
  }

  return resolved
}

export function buildStepPrompt(run, step, resolvedInputs, workspaceRoot) {
  const runDir = getRunDir(workspaceRoot, run.runId)
  const stepArtifactDir = safeJoin(runDir, 'artifacts', step.id)
  const relArtifactDir = toPosixRel(workspaceRoot, stepArtifactDir)

  const lines = [
    `You are ${step.role} in DSH Overdrive run ${run.runId}.`,
    `Goal: ${run.plan.goal}`,
    `Your step: [${step.id}] ${step.title}`,
    `Instruction: ${step.instruction}`,
    '',
    'Inputs:',
  ]

  if (!resolvedInputs || resolvedInputs.length === 0) {
    lines.push('- (none)')
  } else {
    for (const item of resolvedInputs) {
      const pathHint = item.path ? ` (${item.path})` : ''
      lines.push(`- ${item.description}${pathHint}`)
      if (item.content) {
        lines.push('  ---')
        for (const contentLine of String(item.content).split('\n')) {
          lines.push(`  ${contentLine}`)
        }
        lines.push('  ---')
      }
    }
  }

  const isInlineOnly = step.inlineOutput === true || !hasWriteTool(step.tools)
  lines.push('')
  if (isInlineOnly) {
    lines.push(`Outputs (inline mode): return ONLY the deliverable body content directly in your response; the scheduler will save it to ${relArtifactDir}/ automatically (do NOT attempt to call file-write tools):`)
  } else {
    lines.push(`Outputs: produce the following files under ${relArtifactDir}/ (or return the full deliverable body content directly in your response):`)
  }
  for (const out of step.outputs ?? []) {
    lines.push(`- ${relArtifactDir}/${out.name} (${out.mediaType || 'text/markdown'})`)
  }

  const toolsText = (step.tools ?? []).length > 0 ? step.tools.join(', ') : 'none'
  const scopeText = (step.writeScope ?? []).length > 0 ? step.writeScope.join(', ') : 'read-only (artifacts dir only)'
  lines.push('')
  lines.push(`Constraints: tools=[${toolsText}]; writeScope=[${scopeText}]; do not read other steps' outputs unless listed in Inputs above.`)
  lines.push('IMPORTANT: 只返回交付正文，不要解释权限、工具或过程，也不要附加“摘要（≤500 字符）”等说明性尾注；若无法写文件，只返回正文内容本身。')

  return lines.join('\n')
}
