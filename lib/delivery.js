/**
 * Delivery assembly and Markdown formatting for status & final reports.
 */

import { getFinalStep } from './plan.js'
import { totalTokensUsed } from './state.js'
import { formatDuration, getRunDir, safeJoin, toPosixRel, writeFileAtomic, sha256File } from './util.js'
import { newArtifactId } from './ids.js'
import { stat } from 'node:fs/promises'

export async function buildDelivery(run, workspaceRoot) {
  const finalStepDef = getFinalStep(run.plan)
  const finalStepState = finalStepDef ? run.steps[finalStepDef.id] : null
  const primaryOut = finalStepState?.outputs?.[0]

  let summary = ''
  if (primaryOut?.inline) {
    summary = primaryOut.inline
  } else if (finalStepState?.summary) {
    summary = finalStepState.summary
  } else {
    summary = `Overdrive run ${run.runId} 已完成目标：${run.plan.goal}`
  }

  const deliveryArtifacts = []
  if (workspaceRoot) {
    try {
      const runDir = getRunDir(workspaceRoot, run.runId)
      const deliveryPath = safeJoin(runDir, 'delivery', 'report.md')
      const content = [
        `# Overdrive 交付报告`,
        '',
        `- **Run ID**: \`${run.runId}\``,
        `- **目标**: ${run.plan.goal}`,
        `- **模式**: ${run.mode}`,
        `- **完成条件**: ${run.plan.completion?.criteria ?? '-'}`,
        `- **实际用量**: ${totalTokensUsed(run)} tokens（输入 ${run.compute.actual.tokensIn} / 输出 ${run.compute.actual.tokensOut}，派发 ${run.compute.actual.dispatches} 次，评审 ${run.compute.actual.reviews} 次）`,
        '',
        '## 最终结论',
        '',
        summary,
        '',
      ].join('\n')
      await writeFileAtomic(deliveryPath, content)
      const info = await stat(deliveryPath)
      const hash = await sha256File(deliveryPath)
      deliveryArtifacts.push({
        artifactId: newArtifactId(),
        name: 'report.md',
        path: toPosixRel(workspaceRoot, deliveryPath),
        sha256: hash,
        bytes: info.size,
        mediaType: 'text/markdown',
      })
    } catch {
      // Non-fatal if workspace is read-only in unit tests
    }
  }

  return {
    deliveredAt: Date.now(),
    finalStepId: finalStepDef?.id ?? null,
    summary,
    artifacts: deliveryArtifacts,
  }
}

export function renderStatusMarkdown(run) {
  if (!run) return '当前会话没有 Overdrive 运行记录。'
  const stepList = Object.values(run.steps ?? {})
  const doneCount = stepList.filter((s) => s.status === 'DONE').length
  const totalCount = stepList.length
  const tokensUsed = totalTokensUsed(run)
  const maxTokens = run.compute?.intended?.maxTokens ?? run.plan?.compute?.maxTokens ?? 0

  const lines = [
    `### Overdrive 状态：\`${run.runId}\``,
    '',
    `- **目标**：${run.plan?.goal ?? '-'}`,
    `- **状态**：\`${run.status}\`${run.statusReason ? ` (${run.statusReason})` : ''}`,
    `- **模式**：\`${run.mode}\` | **进度**：${doneCount}/${totalCount} | **Revision**：v${run.revision}`,
    `- **预算**：${tokensUsed} / ${maxTokens} tokens | 派发 ${run.compute?.actual?.dispatches ?? 0} 次 | 评审 ${run.compute?.actual?.reviews ?? 0}/${run.compute?.intended?.reviews ?? 0}`,
  ]

  if (run.jobId) {
    lines.push(`- **后台任务**：\`${run.jobId}\``)
  }
  if (run.error) {
    lines.push(`- **异常**：\`${run.error.code}\` — ${run.error.message}`)
  }

  lines.push('', '| 步骤 | 角色 | 模型 | 状态 | 耗时 | Token |', '| --- | --- | --- | --- | --- | --- |')
  for (const s of stepList) {
    const modelLabel = s.model ? `${s.model.provider}/${s.model.model}` : '-'
    const elapsed = s.startedAt && s.settledAt ? formatDuration(s.settledAt - s.startedAt) : '-'
    const tok = s.usage ? `${(s.usage.tokensIn || 0) + (s.usage.tokensOut || 0)}` : '-'
    lines.push(`| ${s.id} (${s.title}) | ${s.role} | \`${modelLabel}\` | \`${s.status}\` | ${elapsed} | ${tok} |`)
  }

  return lines.join('\n')
}

export function renderReportMarkdown(run) {
  if (!run) return '当前会话没有 Overdrive 运行记录。'
  if (run.delivery?.summary) {
    const parts = [
      `### Overdrive 交付结果（\`${run.runId}\`）`,
      '',
      `- **目标**：${run.plan?.goal ?? '-'}`,
      `- **状态**：\`${run.status}\``,
      '',
      run.delivery.summary,
    ]
    const artPaths = (run.delivery.artifacts ?? []).map((a) => `\`${a.path}\``)
    if (artPaths.length > 0) {
      parts.push('', `**交付产物**：${artPaths.join(', ')}`)
    }
    return parts.join('\n')
  }
  const finalStepDef = run.plan ? getFinalStep(run.plan) : null
  const finalStep = finalStepDef ? run.steps?.[finalStepDef.id] : null
  if (finalStep?.outputs?.[0]?.inline) {
    return finalStep.outputs[0].inline
  }
  return `Overdrive run \`${run.runId}\` 当前状态为 \`${run.status}\`，尚未生成最终交付。`
}
