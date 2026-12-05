/**
 * Session checkpoint recovery (Section 5.11, 10.1.4, 12.1).
 *
 * Triggered on `session/created` and on plugin startup for existing live sessions.
 *
 * Recovery rules:
 * 1. DONE / SETTLED steps: skip and reuse recorded outputs/artifacts.
 * 2. DISPATCHED step with live child agent: mark waiting/keep; otherwise outcome is unknown.
 * 3. DISPATCHED step with unknown outcome:
 *    - If read-only AND retry policy permits -> mark READY for safe retry.
 *    - Otherwise (side-effect step or attempts exhausted) -> mark NEEDS_ATTENTION with
 *      error code STEP_OUTCOME_UNKNOWN and options ['verify-output', 'retry', 'cancel'].
 *      Never blindly retry!
 * 4. If all steps are safe to continue and approval is valid -> re-enqueue via runtime.
 */

import { hashPlan } from './hash.js'
import { isWriterStep } from './policy.js'
import {
  appendLog,
  isReviewRole,
  setRunError,
  transition,
  updateStep,
} from './state.js'
import { writeRun } from './events.js'

const ACTIVE_RUN_STATUSES = new Set(['QUEUED', 'RUNNING', 'REVIEWING', 'INTEGRATING'])

export function recoverSessionRuns(ctx, session, state, runtime) {
  if (!session || !state || typeof state !== 'object' || !state.runs) return []

  const recovered = []
  for (const run of Object.values(state.runs)) {
    if (!run || !run.runId) continue
    if (!ACTIVE_RUN_STATUSES.has(run.status)) continue
    if (runtime.isJobActive(run.runId)) continue

    // Verify approval integrity before recovering
    const validApproval = Boolean(
      run.approval &&
      run.approval.planHash === run.planHash &&
      run.approval.revision === run.revision &&
      hashPlan(run.plan) === run.planHash,
    )
    if (!validApproval) {
      let flagged = setRunError(
        run,
        'APPROVAL_INVALID',
        '恢复时发现审批无效或计划哈希不匹配，已暂停等待人工处理。',
      )
      flagged = transition(flagged, 'NEEDS_ATTENTION', 'recovery approval check failed')
      flagged = appendLog(flagged, '重启恢复拦截：审批无效或 planHash 校验失败')
      writeRun(ctx, session, flagged)
      recovered.push({ runId: run.runId, action: 'needs_attention' })
      continue
    }

    let next = run
    let needsAttention = false
    const now = Date.now()

    for (const stepDef of run.plan?.steps ?? []) {
      const st = next.steps?.[stepDef.id]
      if (!st) continue

      if (st.status === 'DONE') continue
      if (st.status === 'SETTLED') {
        if (isReviewRole(stepDef.role)) {
          next = updateStep(next, stepDef.id, { status: 'REVIEWED' }, now)
        }
        next = updateStep(next, stepDef.id, { status: 'DONE' }, now)
        continue
      }

      if (st.status === 'DISPATCHED') {
        const liveChild = st.agentId ? ctx.agents?.get?.(st.agentId) : null
        if (liveChild) {
          // Child is still alive in this process; do not interrupt, mark attention if orphaned
          continue
        }

        const writer = isWriterStep(stepDef)
        const maxAttempts = stepDef.retry?.maxAttempts ?? 1
        const onlyIfReadOnly = stepDef.retry?.onlyIfReadOnly !== false
        const safeAutoRetry = !writer && onlyIfReadOnly && (st.attempts ?? 0) < maxAttempts

        if (safeAutoRetry) {
          next = updateStep(
            next,
            stepDef.id,
            {
              status: 'READY',
              dispatchId: null,
              agentId: null,
              error: { code: 'RECOVERED_RETRY', message: '进程重启后自动重排只读步骤' },
            },
            now,
          )
          next = appendLog(next, `恢复：只读步骤 ${stepDef.id} 重置为 READY`, now)
        } else {
          needsAttention = true
          next = updateStep(
            next,
            stepDef.id,
            {
              status: 'NEEDS_ATTENTION',
              settledAt: now,
              error: {
                code: 'STEP_OUTCOME_UNKNOWN',
                message: `进程重启时步骤 "${stepDef.id}" 已派发但结果未知，未盲目重试。`,
              },
              attention: {
                code: 'STEP_OUTCOME_UNKNOWN',
                options: ['verify-output', 'retry', 'cancel'],
                reason: `步骤 "${stepDef.id}" 在中断前已派发（agentId=${st.agentId ?? 'unknown'}），请检查产物后运行 /overdrive retry ${run.runId} ${stepDef.id} 或 /overdrive cancel ${run.runId}`,
              },
            },
            now,
          )
          next = appendLog(next, `恢复：步骤 ${stepDef.id} 结果未知，标记 NEEDS_ATTENTION`, now)
        }
      }
    }

    if (needsAttention) {
      next = setRunError(
        next,
        'STEP_OUTCOME_UNKNOWN',
        '重启恢复发现结果未知的已派发步骤，等待人工确认（verify-output / retry / cancel）。',
      )
      next = transition(next, 'NEEDS_ATTENTION', 'recovery unknown step outcome', now)
      writeRun(ctx, session, next)
      recovered.push({ runId: run.runId, action: 'needs_attention' })
      continue
    }

    // Check if there is a live parent agent ready to resume pending/ready steps
    const liveAgent = ctx.agents?.get?.(session.id)
    if (liveAgent && ctx.jobs?.start) {
      try {
        next = appendLog(next, '重启恢复：复用已完成步骤并继续调度剩余步骤', now)
        runtime.startApprovedRun({ session, agent: liveAgent, run: next })
        recovered.push({ runId: run.runId, action: 'resumed' })
      } catch (err) {
        // e.g. job controller not yet attached for cold session
        next = appendLog(next, `重启恢复暂缓入队（等待会话激活）：${err?.message ?? err}`, now)
        writeRun(ctx, session, next)
        recovered.push({ runId: run.runId, action: 'deferred' })
      }
    } else {
      next = appendLog(next, '重启恢复：已加载检查点状态，等待会话激活后继续', now)
      writeRun(ctx, session, next)
      recovered.push({ runId: run.runId, action: 'loaded' })
    }
  }

  return recovered
}
