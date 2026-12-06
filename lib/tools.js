/**
 * Overdrive Host Tools (Section 8.2.7):
 *   - overdrive_plan
 *   - overdrive_start
 *   - overdrive_status
 *   - overdrive_report
 *   - overdrive_cancel
 */

import { validatePlan } from './plan.js'
import { hashPlan } from './hash.js'
import { newApprovalId, newRunId } from './ids.js'
import {
  appendLog,
  createRunState,
  isTerminalRunStatus,
  recordApproval,
  setRunError,
  totalTokensUsed,
  transition,
} from './state.js'
import { findLatestRun, readRun, readRuns, writeRun } from './events.js'
import { renderReportMarkdown, renderStatusMarkdown } from './delivery.js'

async function collectCatalog(ctx) {
  const catalog = []
  try {
    const providers = ctx.llm?.listProviders?.() ?? []
    for (const p of providers) {
      const models = (await ctx.llm?.listModels?.(p.id)) ?? []
      for (const m of models) {
        catalog.push({ provider: m.provider ?? p.id, id: m.id, name: m.name })
      }
    }
  } catch {
    // Catalog query failure falls back to empty (allowedModels still checked syntactically)
  }
  return catalog
}

function buildEstimate(plan) {
  const reviewCount = plan.steps.filter((s) => s.role.toLowerCase().startsWith('review')).length
  const minTokens = Math.min(plan.compute.maxTokens, Math.max(2000, Math.round(plan.compute.maxTokens * 0.2)))
  return {
    stepCount: plan.steps.length,
    reviewCount,
    maxAgents: plan.compute.maxAgents,
    maxConcurrency: plan.compute.maxConcurrency,
    maxTokens: plan.compute.maxTokens,
    estimatedTokenRange: `${minTokens}–${plan.compute.maxTokens}`,
    maxWallClockSec: plan.compute.maxWallClockSec,
    mode: plan.compute.mode,
  }
}

export function registerTools(ctx, config, runtime) {
  const disposers = []

  // 1. overdrive_plan
  disposers.push(
    ctx.tools.register({
      name: 'overdrive_plan',
      description:
        '提交一份完整的 DSH Overdrive 多步骤/多模型执行计划并生成计划审批卡（不派发子代理）。计划必须符合 planVersion=1 规范并包含唯一最终 lead 步骤。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['plan'],
        properties: {
          plan: {
            type: 'object',
            description: '完整 Overdrive v1 计划对象',
            required: ['planVersion', 'goal', 'leader', 'steps', 'compute', 'policy', 'completion'],
            properties: {
              planVersion: { type: 'number', description: '固定为 1' },
              goal: { type: 'string', description: '任务总目标（非空，<=2000 字符）' },
              leader: {
                type: 'object',
                required: ['role', 'provider', 'model'],
                properties: {
                  role: { type: 'string', description: '主管角色名，建议 "lead"' },
                  provider: { type: 'string', description: '模型提供商 ID，如 "deepseek-official"' },
                  model: { type: 'string', description: '模型 ID，如 "deepseek-flash"' },
                  reasoningEffort: { type: 'string' },
                },
              },
              steps: {
                type: 'array',
                description: 'DAG 步骤列表；恰好有一个最终步骤（无下游依赖）且 role === "lead"，其 model 必须与 plan.leader 一致',
                items: {
                  type: 'object',
                  required: ['id', 'title', 'role', 'model', 'instruction', 'dependsOn', 'outputs'],
                  properties: {
                    id: { type: 'string', description: '唯一小写标识 [a-z0-9_-]' },
                    title: { type: 'string' },
                    role: { type: 'string', description: '角色名；最终步骤必须为 "lead"；极致模式需含至少一个 "review*"' },
                    model: {
                      type: 'object',
                      required: ['provider', 'model'],
                      properties: {
                        provider: { type: 'string' },
                        model: { type: 'string' },
                        reasoningEffort: { type: 'string' },
                      },
                    },
                    instruction: { type: 'string' },
                    inputs: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          kind: { type: 'string', description: 'text | artifact | file' },
                          ref: { type: 'string' },
                          description: { type: 'string' },
                        },
                      },
                    },
                    dependsOn: { type: 'array', items: { type: 'string' } },
                    outputs: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['name'],
                        properties: {
                          name: { type: 'string', description: '安全单层文件名，如 points.md' },
                          mediaType: { type: 'string', description: '默认 text/markdown' },
                        },
                      },
                    },
                    inlineOutput: {
                      type: 'boolean',
                      description: '步骤无写工具但声明 outputs 时必须设为 true，表示直接输出交付正文由调度器自动落盘',
                    },
                    tools: { type: 'array', items: { type: 'string' } },
                    writeScope: { type: 'array', items: { type: 'string' }, description: '相对路径，不能含 ..' },
                    maxTokens: { type: 'number' },
                    timeoutSec: { type: 'number' },
                    retry: {
                      type: 'object',
                      properties: {
                        maxAttempts: { type: 'number' },
                        onlyIfReadOnly: { type: 'boolean' },
                      },
                    },
                  },
                },
              },
              compute: {
                type: 'object',
                required: ['mode', 'maxAgents', 'maxConcurrency', 'maxTokens'],
                properties: {
                  mode: { type: 'string', description: 'standard 或 extreme' },
                  maxAgents: { type: 'number' },
                  maxConcurrency: { type: 'number' },
                  maxTokens: { type: 'number' },
                  maxWallClockSec: { type: 'number' },
                },
              },
              policy: {
                type: 'object',
                required: ['allowedModels', 'allowedTools'],
                properties: {
                  allowedModels: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['provider', 'model'],
                      properties: {
                        provider: { type: 'string' },
                        model: { type: 'string' },
                      },
                    },
                  },
                  allowedTools: { type: 'array', items: { type: 'string' } },
                  workspace: { type: 'string', description: '默认 "."' },
                },
              },
              completion: {
                type: 'object',
                required: ['criteria'],
                properties: {
                  criteria: { type: 'string', description: '明确的完成验收条件' },
                },
              },
              fallbacks: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['forStep', 'provider', 'model'],
                  properties: {
                    forStep: { type: 'string' },
                    provider: { type: 'string' },
                    model: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'runId', 'planHash'],
          properties: {
            ok: { type: 'boolean' },
            runId: { type: 'string' },
            planHash: { type: 'string' },
            plan: { type: 'object' },
            estimate: { type: 'object' },
            errors: { type: 'array', items: { type: 'string' } },
          },
        },
        render(_args, value) {
          if (!value.ok) {
            return [
              {
                type: 'text',
                text: `Overdrive 计划校验失败：\n${(value.errors ?? []).map((e) => `- ${e}`).join('\n')}`,
              },
            ]
          }
          const est = value.estimate ?? {}
          return [
            {
              type: 'text',
              text: [
                `Overdrive 计划已生成并等待审批：`,
                `- runId: \`${value.runId}\``,
                `- planHash: \`${value.planHash}\``,
                `- 目标: ${value.plan?.goal ?? ''}`,
                `- 步骤数: ${est.stepCount ?? value.plan?.steps?.length ?? 0} | 模式: ${est.mode ?? 'standard'} | 预算上限: ${est.maxTokens ?? 0} tokens`,
                `请在计划卡点击「批准」，或执行 \`/overdrive approve ${value.runId} ${value.planHash}\`。`,
              ].join('\n'),
            },
          ]
        },
        presentationMeta(_args, value) {
          return {
            ok: value.ok,
            runId: value.runId,
            planHash: value.planHash,
            ...(value.plan ? { plan: value.plan } : {}),
            ...(value.estimate ? { estimate: value.estimate } : {}),
            ...(value.errors ? { errors: value.errors } : {}),
          }
        },
      },
      async execute(args, exec) {
        const session = exec.agent?.session
        if (!session) throw new Error('exec.agent.session is missing')

        // Check active executing run limit per session
        const existingRuns = Object.values(readRuns(ctx, session))
        const activeRunning = existingRuns.filter((r) =>
          ['QUEUED', 'RUNNING', 'REVIEWING', 'INTEGRATING'].includes(r.status),
        )
        if (activeRunning.length >= config.maxRunsPerSession) {
          return {
            ok: false,
            runId: '',
            planHash: '',
            errors: [
              `当前会话已有 ${activeRunning.length} 个进行中的 Overdrive 任务（上限 ${config.maxRunsPerSession}），请等待完成或先取消：${activeRunning.map((r) => r.runId).join(', ')}`,
            ],
          }
        }

        const catalog = await collectCatalog(ctx)
        const validation = validatePlan(args?.plan, config, catalog)
        if (!validation.ok) {
          return {
            ok: false,
            runId: '',
            planHash: '',
            errors: validation.errors,
          }
        }

        const plan = validation.plan
        const planHash = hashPlan(plan)
        const runId = newRunId()
        let run = createRunState(session.id, plan, planHash, runId)
        run = appendLog(run, `计划已创建（${plan.steps.length} 步，模式 ${plan.compute.mode}），等待用户审批`)
        writeRun(ctx, session, run)

        const estimate = buildEstimate(plan)
        return {
          ok: true,
          runId,
          planHash,
          plan,
          estimate,
        }
      },
    }),
  )

  // 2. overdrive_start
  disposers.push(
    ctx.tools.register({
      name: 'overdrive_start',
      description:
        '向用户请求审批并启动一份已提交的 Overdrive 计划（必须提供准确的 runId 与 planHash）。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['runId', 'planHash'],
        properties: {
          runId: { type: 'string', description: 'overdrive_plan 返回的 runId' },
          planHash: { type: 'string', description: 'overdrive_plan 返回的 planHash' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'runId', 'jobId', 'status'],
          properties: {
            ok: { type: 'boolean' },
            runId: { type: 'string' },
            jobId: { type: 'string' },
            status: { type: 'string' },
            alreadyStarted: { type: 'boolean' },
            error: { type: 'string' },
          },
        },
        render(_args, value) {
          if (!value.ok) {
            return [{ type: 'text', text: `Overdrive 启动被拒绝（${value.runId}）：${value.error ?? value.status}` }]
          }
          if (value.alreadyStarted) {
            return [{ type: 'text', text: `Overdrive 任务 ${value.runId} 已在运行或已启动（status=${value.status}, jobId=${value.jobId}）。` }]
          }
          return [
            {
              type: 'text',
              text: `Overdrive 已获批并启动后台任务：runId=\`${value.runId}\`, jobId=\`${value.jobId}\`, status=\`${value.status}\`。`,
            },
          ]
        },
        presentationMeta(_args, value) {
          return {
            ok: value.ok,
            runId: value.runId,
            jobId: value.jobId,
            status: value.status,
            ...(value.alreadyStarted ? { alreadyStarted: true } : {}),
            ...(value.error ? { error: value.error } : {}),
          }
        },
      },
      async execute(args, exec) {
        const session = exec.agent?.session
        if (!session) throw new Error('exec.agent.session is missing')

        const runId = String(args?.runId ?? '').trim()
        const providedHash = String(args?.planHash ?? '').trim()
        const run = readRun(ctx, session, runId)
        if (!run) {
          return { ok: false, runId, jobId: '', status: 'NOT_FOUND', error: `未找到 runId=${runId}` }
        }

        // Idempotent if already approved & queued/running/completed
        if (
          run.approval &&
          ['QUEUED', 'RUNNING', 'REVIEWING', 'INTEGRATING', 'COMPLETED'].includes(run.status)
        ) {
          return {
            ok: true,
            runId,
            jobId: String(run.jobId ?? ''),
            status: run.status,
            alreadyStarted: true,
          }
        }

        // Verify planHash integrity before approval
        const computedHash = hashPlan(run.plan)
        if (providedHash !== run.planHash || computedHash !== run.planHash) {
          let flagged = setRunError(
            run,
            'PLAN_HASH_MISMATCH',
            `计划哈希校验失败（提供=${providedHash}，记录=${run.planHash}，计算=${computedHash}）`,
          )
          flagged = transition(flagged, 'NEEDS_ATTENTION', 'planHash mismatch')
          flagged = appendLog(flagged, '检测到 planHash 不一致，拒绝派发')
          writeRun(ctx, session, flagged)
          return {
            ok: false,
            runId,
            jobId: '',
            status: 'NEEDS_ATTENTION',
            error: 'PLAN_HASH_MISMATCH',
          }
        }

        if (run.status !== 'AWAITING_APPROVAL') {
          return {
            ok: false,
            runId,
            jobId: String(run.jobId ?? ''),
            status: run.status,
            error: `当前状态 ${run.status} 不允许启动（需为 AWAITING_APPROVAL）`,
          }
        }

        const outcome = await ctx.approval.request({
          agent: exec.agent,
          toolName: 'overdrive_start',
          callId: exec.callId,
          reason: `启动 Overdrive：${run.plan.goal}（${run.plan.steps.length} 步，上限 ${run.plan.compute.maxTokens} tokens）`,
          signal: exec.signal,
        })

        const latest = readRun(ctx, session, runId)
        if (!latest || latest.planHash !== run.planHash || latest.revision !== run.revision) {
          return { ok: false, runId, jobId: '', status: latest?.status ?? 'UNKNOWN', error: '计划已更新，请查看新版计划后审批。' }
        }
        if (latest.status !== 'AWAITING_APPROVAL' && !(latest.approval && outcome === 'allowed-once')) {
          return { ok: false, runId, jobId: '', status: latest.status, error: '计划已处理。' }
        }
        if (outcome !== 'allowed-once') {
          if (outcome === 'rejected') {
            let cancelled = transition(run, 'CANCELLED', 'approval rejected')
            cancelled = appendLog(cancelled, '用户拒绝审批，任务取消')
            writeRun(ctx, session, cancelled)
            return { ok: false, runId, jobId: '', status: 'CANCELLED', error: `APPROVAL_${outcome}` }
          }
          return { ok: false, runId, jobId: '', status: run.status, error: `APPROVAL_${outcome}` }
        }

        // Re-check idempotency after async approval wait
        if (latest.approval && ['QUEUED', 'RUNNING', 'REVIEWING', 'INTEGRATING', 'COMPLETED'].includes(latest.status)) {
          return {
            ok: true,
            runId,
            jobId: String(latest.jobId ?? ''),
            status: latest.status,
            alreadyStarted: true,
          }
        }

        if (latest.status !== 'AWAITING_APPROVAL') {
          return { ok: false, runId, jobId: '', status: latest.status, error: '计划已处理。' }
        }
        const approval = {
          approvalId: newApprovalId(),
          planHash: run.planHash,
          revision: run.revision,
          decidedBy: 'user',
          via: 'approval-dialog',
          decidedAt: Date.now(),
        }
        const approvedRun = recordApproval(latest, approval)
        const started = runtime.startApprovedRun({
          session,
          agent: exec.agent,
          run: approvedRun,
          toolCall: exec.callId ? { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId } : undefined,
        })

        return {
          ok: true,
          runId,
          jobId: String(started.jobId ?? ''),
          status: started.run.status,
        }
      },
    }),
  )

  // 3. overdrive_status
  disposers.push(
    ctx.tools.register({
      name: 'overdrive_status',
      description: '查询当前会话中指定或最近一次 Overdrive 任务的运行状态、步骤进度与计算账本。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', description: '可选；省略时返回最近一次 run' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'found'],
          properties: {
            ok: { type: 'boolean' },
            found: { type: 'boolean' },
            runId: { type: 'string' },
            status: { type: 'string' },
            doneSteps: { type: 'number' },
            totalSteps: { type: 'number' },
            tokensUsed: { type: 'number' },
            markdown: { type: 'string' },
          },
        },
        render(_args, value) {
          return [{ type: 'text', text: value.markdown ?? '当前会话没有 Overdrive 运行记录。' }]
        },
      },
      async execute(args, exec) {
        const session = exec.agent?.session
        if (!session) throw new Error('exec.agent.session is missing')
        const run = args?.runId
          ? readRun(ctx, session, String(args.runId).trim())
          : findLatestRun(ctx, session)
        if (!run) {
          return { ok: true, found: false, markdown: '当前会话没有 Overdrive 运行记录。' }
        }
        const steps = Object.values(run.steps ?? {})
        return {
          ok: true,
          found: true,
          runId: run.runId,
          status: run.status,
          doneSteps: steps.filter((s) => s.status === 'DONE').length,
          totalSteps: steps.length,
          tokensUsed: totalTokensUsed(run),
          markdown: renderStatusMarkdown(run),
        }
      },
    }),
  )

  // 4. overdrive_report
  disposers.push(
    ctx.tools.register({
      name: 'overdrive_report',
      description: '获取 Overdrive 任务的最终交付报告与产物摘要。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', description: '可选；省略时返回最近一次 run 的报告' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'found', 'text'],
          properties: {
            ok: { type: 'boolean' },
            found: { type: 'boolean' },
            runId: { type: 'string' },
            status: { type: 'string' },
            text: { type: 'string' },
          },
        },
        render(_args, value) {
          return [{ type: 'text', text: value.text }]
        },
        presentationMeta(_args, value) {
          return {
            ok: value.ok,
            found: value.found,
            runId: value.runId,
            status: value.status,
            text: value.text,
          }
        },
      },
      async execute(args, exec) {
        const session = exec.agent?.session
        if (!session) throw new Error('exec.agent.session is missing')
        const run = args?.runId
          ? readRun(ctx, session, String(args.runId).trim())
          : findLatestRun(ctx, session)
        if (!run) {
          return { ok: true, found: false, text: '当前会话没有 Overdrive 运行记录。' }
        }
        return {
          ok: true,
          found: true,
          runId: run.runId,
          status: run.status,
          text: renderReportMarkdown(run),
        }
      },
    }),
  )

  // 5. overdrive_cancel
  disposers.push(
    ctx.tools.register({
      name: 'overdrive_cancel',
      description: '取消正在等待审批或正在运行的 Overdrive 任务并终止其后台作业。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', description: '可选；省略时取消最近一次 run' },
          reason: { type: 'string', description: '取消原因' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'runId', 'status'],
          properties: {
            ok: { type: 'boolean' },
            runId: { type: 'string' },
            status: { type: 'string' },
            message: { type: 'string' },
          },
        },
        render(_args, value) {
          return [{ type: 'text', text: value.message ?? `Overdrive ${value.runId}: ${value.status}` }]
        },
      },
      async execute(args, exec) {
        const session = exec.agent?.session
        if (!session) throw new Error('exec.agent.session is missing')
        const run = args?.runId
          ? readRun(ctx, session, String(args.runId).trim())
          : findLatestRun(ctx, session)
        if (!run) {
          return { ok: false, runId: String(args?.runId ?? ''), status: 'NOT_FOUND', message: '未找到 Overdrive 任务。' }
        }
        const res = runtime.cancelRun(session, run.runId, args?.reason || 'user requested via tool')
        return {
          ok: res.ok,
          runId: run.runId,
          status: res.status,
          message: res.message,
        }
      },
    }),
  )

  return () => {
    for (const d of disposers) {
      try {
        d?.()
      } catch {
        // ignore
      }
    }
  }
}
