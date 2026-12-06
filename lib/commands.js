/**
 * User-facing slash command `/overdrive` (Section 5.9, 8.2.8, 12.1, 12.3).
 *
 * Subcommands:
 *   approve <runId> <planHash>  — verify hash, record user approval, start job (no second popup)
 *   reject  <runId> [reason]    — mark CANCELLED without dispatching
 *   cancel  <runId> [reason]    — cancel active/pending run and kill job
 *   status  [runId]             — show Markdown status summary
 *   retry   <runId> <stepId>    — user-confirmed retry for NEEDS_ATTENTION/FAILED step
 *   upgrade <runId>             — generate extreme-mode revision requiring re-approval
 *   leader  <runId> <hash> <i>  — switch leader before approval (new revision, old approval invalid)
 *   list                        — list runs in current session
 */

import { hashPlan } from './hash.js'
import { newApprovalId } from './ids.js'
import { getFinalStep, validatePlan } from './plan.js'
import {
  appendLog,
  isReviewRole,
  isTerminalRunStatus,
  recordApproval,
  setRunError,
  transition,
  updateStep,
} from './state.js'
import { findLatestRun, readRun, readRuns, writeRun } from './events.js'
import { renderStatusMarkdown } from './delivery.js'

export function parseOverdriveArgs(rawInput) {
  const trimmed = String(rawInput ?? '').trim()
  if (!trimmed) return { sub: 'status', args: [] }
  const parts = trimmed.split(/\s+/)
  return { sub: parts[0].toLowerCase(), args: parts.slice(1) }
}

export function registerCommands(ctx, config, runtime) {
  return ctx.commands.register({
    name: 'overdrive',
    description: 'Overdrive 控制：approve / reject / cancel / status / retry / upgrade / leader / list',
    input: {
      hint: 'approve <runId> <planHash> | reject <runId> | cancel <runId> | status [runId] | retry <runId> <stepId> | upgrade <runId> | leader <runId> <planHash> <index> | list',
    },
    async handler({ agent, rawInput }) {
      const session = agent?.session
      if (!session) {
        return { kind: 'error', text: '无法定位当前会话（agent.session 缺失）。' }
      }
      const { sub, args } = parseOverdriveArgs(rawInput)

      if (sub === 'list') {
        const runs = Object.values(readRuns(ctx, session))
        if (runs.length === 0) {
          return { kind: 'success', text: '当前会话没有 Overdrive 任务。' }
        }
        runs.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        const lines = runs.map(
          (r) => `- \`${r.runId}\` [${r.status}] (${r.mode}) ${r.plan?.goal ?? ''}`,
        )
        return { kind: 'success', text: lines.join('\n') }
      }

      if (sub === 'status') {
        const run = args[0] ? readRun(ctx, session, args[0]) : findLatestRun(ctx, session)
        return { kind: 'success', text: renderStatusMarkdown(run) }
      }

      if (sub === 'leader') {
        const [runId, expectedHash, index] = args
        const run = readRun(ctx, session, runId)
        if (!run || run.status !== 'AWAITING_APPROVAL' || run.planHash !== expectedHash ||
            hashPlan(run.plan) !== expectedHash || run.compute.actual.dispatches > 0) {
          return { kind: 'error', text: '计划已变化或已开始执行，请重新查看当前计划。' }
        }
        const candidate = /^\d+$/.test(index) && run.plan.policy.allowedModels[Number(index)]
        if (!candidate) return { kind: 'error', text: '请选择计划中允许使用的模型。' }
        const draft = structuredClone(run.plan)
        const final = getFinalStep(draft)
        Object.assign(draft.leader, candidate)
        Object.assign(final.model, candidate)
        const check = validatePlan(draft, config, null)
        if (!check.ok) return { kind: 'error', text: check.errors.join('；') }
        const planHash = hashPlan(check.plan)
        if (planHash === expectedHash) return { kind: 'success', text: '主管已是所选模型。' }
        const next = {
          ...run, plan: check.plan, planHash, revision: run.revision + 1, approval: null,
          steps: { ...run.steps, [final.id]: { ...run.steps[final.id], model: final.model } },
        }
        writeRun(ctx, session, appendLog(next, `主管改为 ${candidate.provider}/${candidate.model}，等待审批`))
        return { kind: 'success', text: '主管和最终交付步骤已更新，请核对后批准。' }
      }

      if (sub === 'approve') {
        const [runId, providedHash] = args
        if (!runId || !providedHash) {
          return { kind: 'error', text: '用法：/overdrive approve <runId> <planHash>' }
        }
        const run = readRun(ctx, session, runId)
        if (!run) {
          return { kind: 'error', text: `未找到 runId=${runId}` }
        }

        // Idempotent if already approved and running/queued/completed
        if (
          run.approval &&
          ['QUEUED', 'RUNNING', 'REVIEWING', 'INTEGRATING', 'COMPLETED'].includes(run.status)
        ) {
          return {
            kind: 'success',
            text: `任务 ${runId} 已处于 ${run.status} 状态（jobId=${run.jobId ?? '-'}），不会重复启动。`,
          }
        }

        // Hash verification
        const computedHash = hashPlan(run.plan)
        if (providedHash !== run.planHash || computedHash !== run.planHash) {
          let flagged = setRunError(
            run,
            'PLAN_HASH_MISMATCH',
            `审批拒绝：planHash 不匹配（提供=${providedHash}，预期=${run.planHash}）`,
          )
          flagged = transition(flagged, 'NEEDS_ATTENTION', 'planHash mismatch on command approve')
          flagged = appendLog(flagged, '命令审批检测到 planHash 篡改/不一致，已拦截')
          writeRun(ctx, session, flagged)
          return {
            kind: 'error',
            text: `拒绝启动：planHash 校验失败，任务 ${runId} 已标记为 NEEDS_ATTENTION。`,
          }
        }

        if (run.status !== 'AWAITING_APPROVAL') {
          return {
            kind: 'error',
            text: `任务 ${runId} 当前状态为 ${run.status}，无法批准。`,
          }
        }

        const approvedRun = recordApproval(run, {
          approvalId: newApprovalId(),
          planHash: run.planHash,
          revision: run.revision,
          decidedBy: 'user',
          via: 'command',
          decidedAt: Date.now(),
        })
        const started = runtime.startApprovedRun({ session, agent, run: approvedRun })
        return {
          kind: 'success',
          text: `已批准并启动 Overdrive 任务 ${runId}（jobId=${started.jobId}）。`,
        }
      }

      if (sub === 'reject') {
        const runId = args[0]
        if (!runId) return { kind: 'error', text: '用法：/overdrive reject <runId> [reason]' }
        const run = readRun(ctx, session, runId)
        if (!run) return { kind: 'error', text: `未找到 runId=${runId}` }
        if (isTerminalRunStatus(run.status)) {
          return { kind: 'success', text: `任务 ${runId} 已处于终态 ${run.status}。` }
        }
        const reason = args.slice(1).join(' ') || 'user rejected'
        let next = transition(run, 'CANCELLED', reason)
        next = appendLog(next, `用户拒绝计划：${reason}`)
        writeRun(ctx, session, next)
        return { kind: 'success', text: `已拒绝计划 ${runId}（状态：CANCELLED）。` }
      }

      if (sub === 'cancel') {
        const runId = args[0] || findLatestRun(ctx, session)?.runId
        if (!runId) return { kind: 'error', text: '当前会话没有可取消的 Overdrive 任务。' }
        const reason = args.slice(1).join(' ') || 'cancelled by user'
        const res = runtime.cancelRun(session, runId, reason)
        return { kind: res.ok ? 'success' : 'error', text: res.message }
      }

      if (sub === 'retry') {
        const [runId, stepId] = args
        if (!runId || !stepId) {
          return { kind: 'error', text: '用法：/overdrive retry <runId> <stepId>' }
        }
        const run = readRun(ctx, session, runId)
        if (!run) return { kind: 'error', text: `未找到 runId=${runId}` }
        const step = run.steps?.[stepId]
        if (!step) return { kind: 'error', text: `任务 ${runId} 中不存在步骤 ${stepId}` }
        if (step.status !== 'NEEDS_ATTENTION' && step.status !== 'FAILED') {
          return {
            kind: 'error',
            text: `步骤 ${stepId} 当前状态为 ${step.status}，仅 NEEDS_ATTENTION 或 FAILED 支持重跑。`,
          }
        }
        if (!run.approval || hashPlan(run.plan) !== run.planHash) {
          return { kind: 'error', text: `任务 ${runId} 缺少有效审批，无法重试。` }
        }
        let next = updateStep(run, stepId, {
          status: 'READY',
          error: null,
          attention: null,
          dispatchId: null,
          agentId: null,
          settledAt: null,
        })
        // Also reset any downstream steps that failed due to this step
        for (const sDef of run.plan.steps) {
          if (sDef.dependsOn.includes(stepId) && next.steps[sDef.id]?.status === 'FAILED') {
            next = updateStep(next, sDef.id, { status: 'PENDING', error: null, settledAt: null })
          }
        }
        next = { ...next, error: null }
        next = appendLog(next, `用户确认重试步骤 ${stepId}`)
        const started = runtime.startApprovedRun({ session, agent, run: next })
        return {
          kind: 'success',
          text: `已重新排队步骤 ${stepId} 并恢复任务 ${runId}（jobId=${started.jobId}）。`,
        }
      }

      if (sub === 'upgrade') {
        const runId = args[0] || findLatestRun(ctx, session)?.runId
        if (!runId) return { kind: 'error', text: '用法：/overdrive upgrade <runId>' }
        const run = readRun(ctx, session, runId)
        if (!run) return { kind: 'error', text: `未找到 runId=${runId}` }
        if (isTerminalRunStatus(run.status)) {
          return { kind: 'error', text: `任务 ${runId} 已结束（${run.status}），无法升级。` }
        }
        const finalDef = getFinalStep(run.plan)
        const existingReview = run.plan.steps.some((s) => isReviewRole(s.role))
        const clonedPlan = JSON.parse(JSON.stringify(run.plan))
        clonedPlan.compute.mode = 'extreme'

        if (!existingReview) {
          // Insert a review step before the final lead step
          const reviewId = 'review-extreme'
          const prevDeps = [...finalDef.dependsOn]
          const reviewStep = {
            id: reviewId,
            title: '极致模式独立评审',
            role: 'reviewer',
            model: { ...clonedPlan.leader },
            instruction:
              '作为独立评审员，严格检查前置步骤产物中的逻辑缺陷、遗漏风险与验收标准符合度，给出修订清单。',
            inputs: prevDeps.map((depId) => ({
              kind: 'artifact',
              ref: depId,
              description: `前置步骤 ${depId} 的输出`,
            })),
            dependsOn: prevDeps,
            outputs: [{ name: 'review.md', mediaType: 'text/markdown' }],
            inlineOutput: true,
            tools: [],
            writeScope: [],
            maxTokens: Math.max(4000, Math.floor((clonedPlan.compute.maxTokens || 200000) * 0.15)),
            timeoutSec: 600,
            retry: { maxAttempts: 1, onlyIfReadOnly: true },
          }
          // Ensure token sum still fits
          const curSum = clonedPlan.steps.reduce((acc, s) => acc + s.maxTokens, 0)
          if (curSum + reviewStep.maxTokens > clonedPlan.compute.maxTokens) {
            const room = Math.max(1000, clonedPlan.compute.maxTokens - curSum)
            if (curSum + 1000 > clonedPlan.compute.maxTokens) {
              // Trim final step slightly to make room
              const targetFinal = clonedPlan.steps.find((s) => s.id === finalDef.id)
              const delta = Math.min(Math.floor(targetFinal.maxTokens * 0.3), 8000)
              targetFinal.maxTokens = Math.max(1000, targetFinal.maxTokens - delta)
              reviewStep.maxTokens = Math.max(1000, delta)
            } else {
              reviewStep.maxTokens = room
            }
          }
          // Ensure maxAgents allows reviewer role
          const distinctRoles = new Set([...clonedPlan.steps.map((s) => s.role), 'reviewer'])
          if (clonedPlan.compute.maxAgents < distinctRoles.size) {
            clonedPlan.compute.maxAgents = Math.min(config.maxAgents, distinctRoles.size)
          }
          const targetFinal = clonedPlan.steps.find((s) => s.id === finalDef.id)
          targetFinal.dependsOn = [reviewId]
          clonedPlan.steps.splice(clonedPlan.steps.length - 1, 0, reviewStep)
        }

        const check = validatePlan(clonedPlan, config, null)
        if (!check.ok) {
          return {
            kind: 'error',
            text: `无法升级为极致模式：${check.errors.join('；')}`,
          }
        }

        // Cancel any live job first before waiting for re-approval
        if (runtime.isJobActive(runId)) {
          runtime.stopJobOnly(session, runId, 'upgrading to extreme mode')
        }

        const newPlan = check.plan
        const newHash = hashPlan(newPlan)
        const nextSteps = { ...run.steps }
        for (const sDef of newPlan.steps) {
          if (!nextSteps[sDef.id]) {
            nextSteps[sDef.id] = {
              id: sDef.id,
              title: sDef.title,
              role: sDef.role,
              model: { ...sDef.model },
              status: 'PENDING',
              attempts: 0,
              dispatchId: null,
              agentId: null,
              startedAt: null,
              settledAt: null,
              outputs: [],
              summary: null,
              promptPreview: null,
              usage: null,
              error: null,
              attention: null,
            }
          }
        }
        const reviewCount = newPlan.steps.filter((s) => isReviewRole(s.role)).length
        let upgraded = {
          ...run,
          upgradeSummary: (existingReview ? '沿用计划中的评审步骤' : '新增独立复核 · ' + newPlan.leader.model)
            + ' · Token 上限 ' + run.plan.compute.maxTokens + ' → ' + newPlan.compute.maxTokens,
          mode: 'extreme',
          plan: newPlan,
          revision: run.revision + 1,
          planHash: newHash,
          approval: null,
          jobId: null,
          steps: nextSteps,
          compute: {
            ...run.compute,
            intended: {
              ...run.compute.intended,
              steps: newPlan.steps.length,
              reviews: reviewCount,
              maxTokens: newPlan.compute.maxTokens,
              maxAgents: newPlan.compute.maxAgents,
            },
          },
        }
        upgraded = transition(upgraded, 'AWAITING_APPROVAL', 'upgraded to extreme mode')
        upgraded = appendLog(upgraded, `升级为极致模式 revision v${upgraded.revision}，等待重新审批`)
        writeRun(ctx, session, upgraded)

        return {
          kind: 'success',
          text: `已升级为极致模式（revision v${upgraded.revision}），请重新审批：\n\`/overdrive approve ${runId} ${newHash}\``,
        }
      }

      return {
        kind: 'error',
        text: `未知子命令 "${sub}"。支持：approve / reject / cancel / status / retry / upgrade / list`,
      }
    },
  })
}
