/**
 * DAG Scheduler & Run Execution Engine (Section 9.2.1, DECISIONS.md #3 & #4).
 *
 * - Enforces approval & planHash integrity before dispatching ANY step (Hard Rule 5).
 * - Enforces maxConcurrency across ready steps.
 * - Serializes writer steps (DECISIONS.md #3: shared workspace + serial writes).
 * - Checks token & wall-clock budgets before & after each step (BUDGET_EXCEEDED).
 * - Propagates upstream failures cleanly without deadlocking.
 * - Writes whole-value RunState snapshot on every step settlement.
 * - Builds final delivery report on completion.
 */

import { hashPlan } from './hash.js'
import { getFinalStep } from './plan.js'
import {
  addArtifacts,
  addComputeActual,
  appendLog,
  isReviewRole,
  setDelivery,
  setJobId,
  setRunError,
  transition,
  updateStep,
} from './state.js'
import { readRun, writeRun } from './events.js'
import { checkBudget, isWriterStep } from './policy.js'
import { dispatchStep } from './dispatch.js'
import { buildDelivery } from './delivery.js'
import { formatErrorMessage, getWorkspaceRoot } from './util.js'

function depsAllDone(stepDef, stepsMap) {
  return (stepDef.dependsOn ?? []).every((depId) => stepsMap[depId]?.status === 'DONE')
}

function hasFailedDep(stepDef, stepsMap) {
  return (stepDef.dependsOn ?? []).find((depId) => stepsMap[depId]?.status === 'FAILED') ?? null
}

function hasAttentionDep(stepDef, stepsMap) {
  return (stepDef.dependsOn ?? []).find((depId) => stepsMap[depId]?.status === 'NEEDS_ATTENTION') ?? null
}

export async function executeRun({ ctx, session, agent, run: initialRun, config, signal, job, runtime }) {
  let run = initialRun
  const persist = (nextRun) => {
    run = nextRun
    writeRun(ctx, session, run)
    return run
  }

  // Hard Rule 5: verify valid approval + planHash + revision before ANY dispatch
  const computedHash = hashPlan(run.plan)
  if (
    !run.approval ||
    run.approval.planHash !== run.planHash ||
    run.approval.revision !== run.revision ||
    computedHash !== run.planHash
  ) {
    let blocked = setRunError(
      run,
      'APPROVAL_INVALID',
      '缺少有效审批或 planHash/revision 不匹配，拒绝派发子代理。',
    )
    blocked = transition(blocked, 'NEEDS_ATTENTION', 'invalid approval')
    blocked = appendLog(blocked, '调度前复检失败：审批无效或计划已变更')
    persist(blocked)
    return { status: 'failed', detail: 'APPROVAL_INVALID' }
  }

  const workspaceRoot = getWorkspaceRoot(session, run.plan.policy?.workspace)
  const finalStepDef = getFinalStep(run.plan)
  const maxConcurrency = Math.min(
    config.maxConcurrency,
    run.plan.compute?.maxConcurrency ?? config.maxConcurrency,
  )

  if (run.status === 'QUEUED' || run.status === 'NEEDS_ATTENTION') {
    let started = transition(run, 'RUNNING', 'scheduler started')
    started = appendLog(started, `开始执行 DAG（并发上限 ${maxConcurrency}，写步骤串行）`)
    persist(started)
  }

  const activePromises = new Set()
  const activeStepIds = new Set()
  let activeWriterStepId = null
  const totalSteps = run.plan.steps.length

  const updateProgress = () => {
    const done = Object.values(run.steps).filter((s) => s.status === 'DONE').length
    job?.updateProgress?.(`${done}/${totalSteps}`)
  }

  const computeRunPhase = () => {
    for (const sid of activeStepIds) {
      const def = run.plan.steps.find((s) => s.id === sid)
      if (def && def.id === finalStepDef?.id) return 'INTEGRATING'
      if (def && isReviewRole(def.role)) return 'REVIEWING'
    }
    return 'RUNNING'
  }

  try {
    while (!signal?.aborted) {
      // 1. Check budget before scheduling more steps
      const budget = checkBudget(run)
      if (!budget.ok) {
        let failed = setRunError(run, budget.code, budget.message)
        failed = transition(failed, 'FAILED', budget.code)
        failed = appendLog(failed, `预算超限停止：${budget.message}`)
        persist(failed)
        return { status: 'failed', detail: budget.code }
      }

      // 2. Mark settled steps from earlier recovery as DONE if they already completed outputs
      let changed = false
      for (const sDef of run.plan.steps) {
        const st = run.steps[sDef.id]
        if (!st) continue
        if (st.status === 'SETTLED') {
          run = updateStep(run, sDef.id, { status: isReviewRole(sDef.role) ? 'REVIEWED' : 'DONE' })
          if (run.steps[sDef.id].status === 'REVIEWED') {
            run = updateStep(run, sDef.id, { status: 'DONE' })
          }
          changed = true
        }
      }

      // 3. Propagate upstream FAILED to downstream PENDING/READY steps
      for (const sDef of run.plan.steps) {
        const st = run.steps[sDef.id]
        if (!st || (st.status !== 'PENDING' && st.status !== 'READY')) continue
        const failedDep = hasFailedDep(sDef, run.steps)
        if (failedDep) {
          run = updateStep(run, sDef.id, {
            status: 'FAILED',
            settledAt: Date.now(),
            error: { code: 'UPSTREAM_FAILED', message: `依赖步骤 "${failedDep}" 失败` },
          })
          changed = true
        }
      }
      if (changed) persist(run)

      // 4. Find READY steps
      const readyDefs = []
      for (const sDef of run.plan.steps) {
        const st = run.steps[sDef.id]
        if (!st) continue
        if (st.status === 'PENDING' && depsAllDone(sDef, run.steps)) {
          run = updateStep(run, sDef.id, { status: 'READY' })
          readyDefs.push(sDef)
        } else if (st.status === 'READY' && depsAllDone(sDef, run.steps)) {
          readyDefs.push(sDef)
        }
      }

      // 5. Launch ready steps up to maxConcurrency, enforcing serial writes
      for (const sDef of readyDefs) {
        if (activePromises.size >= maxConcurrency) break
        if (activeStepIds.has(sDef.id)) continue

        const writer = isWriterStep(sDef)
        if (writer && activeWriterStepId !== null) {
          // DECISIONS.md #3: serialize writer steps
          continue
        }

        if (writer) activeWriterStepId = sDef.id
        activeStepIds.add(sDef.id)

        const attemptNo = (run.steps[sDef.id]?.attempts ?? 0) + 1
        let pre = updateStep(run, sDef.id, {
          status: 'DISPATCHED',
          attempts: attemptNo,
          startedAt: Date.now(),
          error: null,
          attention: null,
        })
        const nextPhase = computeRunPhase()
        if (pre.status !== nextPhase) {
          pre = transition(pre, nextPhase, `step ${sDef.id} dispatched`)
        }
        pre = addComputeActual(pre, { dispatches: 1 })
        pre = appendLog(pre, `派发步骤 ${sDef.id} (${sDef.role} -> ${sDef.model.provider}/${sDef.model.model})`)
        persist(pre)
        updateProgress()

        const stepPromise = (async () => {
          try {
            const res = await dispatchStep(ctx, {
              session,
              agent,
              run,
              step: sDef,
              workspaceRoot,
              config,
              signal,
              job,
              runtime,
              onDispatched({ dispatchId, agentId, model, promptPreview }) {
                const updated = updateStep(run, sDef.id, {
                  dispatchId,
                  agentId,
                  model,
                  promptPreview,
                })
                persist(updated)
              },
              onPolicyViolation(violation) {
                const logged = appendLog(
                  run,
                  `[POLICY_DENIED] 步骤 ${sDef.id} 越界调用工具 "${violation.tool}"：${violation.reason}`,
                  violation.at,
                )
                persist(logged)
              },
            })

            const now = Date.now()
            let settled = updateStep(run, sDef.id, {
              status: 'SETTLED',
              settledAt: now,
              outputs: res.outputs,
              summary: res.summary,
              usage: res.usage,
              model: res.model,
              promptPreview: res.promptPreview,
              error: null,
            })
            settled = addArtifacts(settled, res.outputs, now)
            settled = addComputeActual(
              settled,
              {
                tokensIn: res.usage?.tokensIn ?? 0,
                tokensOut: res.usage?.tokensOut ?? 0,
                reviews: isReviewRole(sDef.role) ? 1 : 0,
              },
              now,
            )

            // Transition SETTLED -> (REVIEWED ->) DONE
            if (isReviewRole(sDef.role)) {
              settled = updateStep(settled, sDef.id, { status: 'REVIEWED' }, now)
            }
            settled = updateStep(settled, sDef.id, { status: 'DONE' }, now)
            settled = appendLog(
              settled,
              `步骤 ${sDef.id} 完成（产物 ${res.outputs.length} 个，tokens ${(res.usage?.tokensIn ?? 0) + (res.usage?.tokensOut ?? 0)}）`,
              now,
            )
            persist(settled)
            updateProgress()
          } catch (err) {
            const now = Date.now()
            const msg = formatErrorMessage(err)
            const code = err?.code || 'STEP_FAILED'
            const errUsage = err?.usage && ((err.usage.tokensIn ?? 0) > 0 || (err.usage.tokensOut ?? 0) > 0)
              ? { tokensIn: err.usage.tokensIn ?? 0, tokensOut: err.usage.tokensOut ?? 0 }
              : null

            if (errUsage) {
              run = addComputeActual(run, errUsage, now)
            }

            // If run itself was cancelled via signal, stop cleanly
            if (signal?.aborted) {
              const abortedStep = updateStep(
                run,
                sDef.id,
                {
                  status: 'FAILED',
                  settledAt: now,
                  ...(errUsage ? { usage: errUsage } : {}),
                  error: { code: 'CANCELLED', message: msg },
                },
                now,
              )
              persist(abortedStep)
              return
            }

            // Retry check: only if allowed by retry policy AND (read-only or !onlyIfReadOnly)
            const maxAttempts = sDef.retry?.maxAttempts ?? 1
            const onlyIfReadOnly = sDef.retry?.onlyIfReadOnly !== false
            const canRetry =
              attemptNo < maxAttempts &&
              (!onlyIfReadOnly || !writer) &&
              code !== 'POLICY_MODEL_DENIED' &&
              code !== 'POLICY_TOOL_DENIED' &&
              code !== 'POLICY_DENIED'

            if (canRetry) {
              let retrying = updateStep(
                run,
                sDef.id,
                {
                  status: 'READY',
                  settledAt: null,
                  ...(errUsage ? { usage: errUsage } : {}),
                  error: { code, message: `第 ${attemptNo} 次失败，准备重试：${msg}` },
                },
                now,
              )
              retrying = appendLog(retrying, `步骤 ${sDef.id} 第 ${attemptNo} 次失败，自动重试：${msg}`, now)
              persist(retrying)
            } else if (code === 'MODEL_UNAVAILABLE') {
              let attn = updateStep(
                run,
                sDef.id,
                {
                  status: 'NEEDS_ATTENTION',
                  settledAt: now,
                  ...(errUsage ? { usage: errUsage } : {}),
                  error: { code, message: msg },
                  attention: {
                    code,
                    options: ['retry', 'cancel'],
                    reason: msg,
                  },
                },
                now,
              )
              attn = appendLog(attn, `步骤 ${sDef.id} 模型不可用，等待人工处理：${msg}`, now)
              persist(attn)
            } else {
              let failedStep = updateStep(
                run,
                sDef.id,
                {
                  status: 'FAILED',
                  settledAt: now,
                  ...(errUsage ? { usage: errUsage } : {}),
                  error: { code, message: msg },
                },
                now,
              )
              failedStep = appendLog(failedStep, `步骤 ${sDef.id} 失败 (${code})：${msg}`, now)
              persist(failedStep)
            }
          } finally {
            activeStepIds.delete(sDef.id)
            if (activeWriterStepId === sDef.id) activeWriterStepId = null
            activePromises.delete(stepPromise)
          }
        })()

        activePromises.add(stepPromise)
      }

      // 6. Check termination or wait for next active step to settle
      if (activePromises.size > 0) {
        await Promise.race(activePromises)
        continue
      }

      // No active steps remain: evaluate final state
      const allSteps = Object.values(run.steps)
      const allDone = allSteps.every((s) => s.status === 'DONE')
      if (allDone) {
        const delivery = await buildDelivery(run, workspaceRoot)
        let doneRun = setDelivery(run, delivery)
        doneRun = transition(doneRun, 'COMPLETED', 'all steps completed')
        doneRun = appendLog(doneRun, '所有步骤已完成，交付报告已生成')
        persist(doneRun)
        updateProgress()
        return {
          status: 'completed',
          detail: `completed ${totalSteps}/${totalSteps}`,
          result: delivery.summary,
        }
      }

      const anyAttention = allSteps.some((s) => s.status === 'NEEDS_ATTENTION')
      if (anyAttention) {
        let attnRun = setRunError(
          run,
          'NEEDS_ATTENTION',
          '部分步骤需要人工确认（使用 /overdrive retry <runId> <stepId> 或取消）。',
        )
        attnRun = transition(attnRun, 'NEEDS_ATTENTION', 'step requires attention')
        persist(attnRun)
        return { status: 'failed', detail: 'NEEDS_ATTENTION' }
      }

      const anyFailed = allSteps.some((s) => s.status === 'FAILED')
      if (anyFailed) {
        const failedSteps = allSteps.filter((s) => s.status === 'FAILED')
        const failedIds = failedSteps.map((s) => s.id).join(', ')
        const policyDeniedStep = failedSteps.find((s) => s.error?.code === 'POLICY_DENIED')
        const runErrCode = policyDeniedStep ? 'POLICY_DENIED' : 'STEP_FAILED'
        const runErrMsg = policyDeniedStep
          ? policyDeniedStep.error.message
          : `步骤执行失败：${failedIds}`
        let failRun = setRunError(run, runErrCode, runErrMsg)
        failRun = transition(failRun, 'FAILED', `failed steps: ${failedIds}`)
        persist(failRun)
        return { status: 'failed', detail: `${runErrCode}:${failedIds}` }
      }

      // Otherwise stuck (e.g. waiting on attention dep or deadlock)
      const stuckOnAttention = run.plan.steps.some((sDef) => hasAttentionDep(sDef, run.steps))
      if (stuckOnAttention) {
        let attnRun = transition(run, 'NEEDS_ATTENTION', 'blocked on attention step')
        persist(attnRun)
        return { status: 'failed', detail: 'NEEDS_ATTENTION' }
      }

      let deadlockRun = setRunError(run, 'SCHEDULER_DEADLOCK', '无就绪步骤且未全部完成（DAG 死锁）')
      deadlockRun = transition(deadlockRun, 'FAILED', 'deadlock')
      persist(deadlockRun)
      return { status: 'failed', detail: 'SCHEDULER_DEADLOCK' }
    }

    // Signal aborted -> wait briefly for active disposes, mark CANCELLED
    if (activePromises.size > 0) {
      await Promise.allSettled(activePromises)
    }
    const latest = readRun(ctx, session, run.runId) ?? run
    if (latest.status !== 'CANCELLED') {
      let cancelled = transition(latest, 'CANCELLED', 'aborted')
      cancelled = appendLog(cancelled, '任务已取消，所有子代理已释放')
      persist(cancelled)
    }
    return { status: 'killed', detail: 'cancelled' }
  } catch (err) {
    const msg = formatErrorMessage(err)
    let failed = setRunError(run, 'RUNTIME_ERROR', msg)
    failed = transition(failed, 'FAILED', msg)
    failed = appendLog(failed, `运行时异常：${msg}`)
    persist(failed)
    return { status: 'failed', detail: msg }
  }
}

/**
 * Runtime controller coordinating active jobs per runId.
 */
export function createRuntime(ctx, config) {
  const activeJobs = new Map() // runId -> { jobId, sessionId, controller }
  const activeDispatches = new Map() // childSessionId -> { runId, step, workspaceRoot, runDir, job, violations, onViolation }

  const isJobActive = (runId) => activeJobs.has(runId)

  const registerActiveDispatch = (childSessionId, record) => {
    if (!childSessionId) return
    activeDispatches.set(String(childSessionId), record)
  }

  const getActiveDispatch = (childSessionId) => {
    if (!childSessionId) return undefined
    return activeDispatches.get(String(childSessionId))
  }

  const unregisterActiveDispatch = (childSessionId) => {
    if (!childSessionId) return
    activeDispatches.delete(String(childSessionId))
  }

  const runtimeApi = {
    activeJobs,
    activeDispatches,
    isJobActive,
    registerActiveDispatch,
    getActiveDispatch,
    unregisterActiveDispatch,
    startApprovedRun: null,
    stopJobOnly: null,
    cancelRun: null,
  }

  const startApprovedRun = ({ session, agent, run, toolCall }) => {
    if (activeJobs.has(run.runId)) {
      const existing = activeJobs.get(run.runId)
      return { jobId: existing.jobId, run }
    }

    let queued = run
    if (queued.status !== 'QUEUED') {
      queued = transition(queued, 'QUEUED', 'approved and queued')
    }
    queued = appendLog(queued, '已批准，正在启动后台调度任务')

    let controller
    const jobId = ctx.jobs.start({
      kind: 'overdrive',
      label: `Overdrive: ${queued.plan.goal.slice(0, 60)}`,
      owner: session.id,
      ...(toolCall ? { toolCall } : {}),
      run(job) {
        controller = new AbortController()
        const done = (async () => {
          // Yield one microtask so jobId & QUEUED snapshot commit before scheduler starts
          await Promise.resolve()
          try {
            const current = readRun(ctx, session, queued.runId) ?? queued
            return await executeRun({
              ctx,
              session,
              agent,
              run: current,
              config,
              signal: controller.signal,
              job,
              runtime: runtimeApi,
            })
          } finally {
            activeJobs.delete(queued.runId)
          }
        })()
        return {
          cancel(reason) {
            controller.abort(new Error(reason || 'cancelled'))
          },
          done,
        }
      },
    })

    queued = setJobId(queued, jobId)
    writeRun(ctx, session, queued)
    activeJobs.set(queued.runId, { jobId: String(jobId), sessionId: String(session.id), controller })
    return { jobId: String(jobId), run: queued }
  }

  const stopJobOnly = (session, runId, reason = 'stopped') => {
    const active = activeJobs.get(runId)
    if (active) {
      try {
        active.controller?.abort?.(new Error(reason))
      } catch {
        // ignore
      }
      try {
        ctx.jobs?.kill?.(active.jobId, session.id, reason)
      } catch {
        // ignore
      }
      activeJobs.delete(runId)
    }
  }

  const cancelRun = (session, runId, reason = 'cancelled by user') => {
    const run = readRun(ctx, session, runId)
    if (!run) {
      return { ok: false, status: 'NOT_FOUND', message: `未找到 runId=${runId}` }
    }
    if (run.status === 'COMPLETED' || run.status === 'CANCELLED' || run.status === 'FAILED') {
      return { ok: true, status: run.status, message: `任务 ${runId} 已处于终态 ${run.status}。` }
    }

    stopJobOnly(session, runId, reason)
    if (run.jobId) {
      try {
        ctx.jobs?.kill?.(run.jobId, session.id, reason)
      } catch {
        // job may already be settled
      }
    }

    let cancelled = transition(run, 'CANCELLED', reason)
    cancelled = appendLog(cancelled, `任务已取消：${reason}`)
    writeRun(ctx, session, cancelled)
    return { ok: true, status: 'CANCELLED', message: `已取消 Overdrive 任务 ${runId}。` }
  }

  runtimeApi.startApprovedRun = startApprovedRun
  runtimeApi.stopJobOnly = stopJobOnly
  runtimeApi.cancelRun = cancelRun
  return runtimeApi
}
