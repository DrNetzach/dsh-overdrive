/**
 * M0 Go/No-Go probes (registered only when config.probes === true).
 *
 * 1. overdrive_probe_record     — appendPluginRecord('plugin:overdrive/run', ...)
 * 2. overdrive_probe_projection — ctx.sessionProjections.stateOf(session, 'overdrive')
 * 3. overdrive_probe_subagent   — ctx.subagents.startActivation({ provider: 'spawn', agentOptions })
 * 4. overdrive_probe_job        — ctx.jobs.start({ kind: 'overdrive', ... })
 */

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { getDshSessionResolutionInfo, loadDshSessionSync } from './dsh.js'

export function registerProbeProjection(ctx) {
  return ctx.sessionProjections.register({
    key: 'overdrive',
    stateSchema: z.object({ runs: z.record(z.string(), z.unknown()) }),
    init: () => ({ runs: {} }),
    apply(state, event) {
      if (event.type !== 'plugin:overdrive/run') return state
      const run = event.data?.run
      if (!run?.runId) return state
      return { ...state, runs: { ...state.runs, [run.runId]: run } }
    },
    wire: {
      viewSchema: z.object({ runs: z.record(z.string(), z.unknown()) }),
      view: (state) => state,
    },
    stateVersion: 1,
  })
}

export function registerProbes(ctx) {
  const disposers = []

  // 1. Probe: appendPluginRecord
  disposers.push(
    ctx.tools.register({
      name: 'overdrive_probe_record',
      description: 'M0 probe: write a synthetic plugin:overdrive/run record via appendPluginRecord.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runId: { type: 'string', description: 'Optional probe runId' },
          note: { type: 'string', description: 'Optional marker text' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'seq', 'runId', 'anchor'],
          properties: {
            ok: { type: 'boolean' },
            seq: { type: 'number' },
            runId: { type: 'string' },
            anchor: { type: 'string' },
            sessionId: { type: 'string' },
          },
        },
        render(_args, value) {
          return [{
            type: 'text',
            text: `overdrive_probe_record ok: seq=${value.seq}, runId=${value.runId}, sessionId=${value.sessionId}, anchor=${value.anchor}`,
          }]
        },
      },
      async execute(args, exec) {
        const session = exec.agent?.session
        if (!session) throw new Error('exec.agent.session is missing')
        const { appendPluginRecord } = loadDshSessionSync()
        const info = getDshSessionResolutionInfo()
        const runId = (typeof args?.runId === 'string' && args.runId.trim())
          ? args.runId.trim()
          : `probe-${randomUUID()}`
        const now = Date.now()
        const fakeRun = {
          runId,
          sessionId: String(session.id),
          createdAt: now,
          updatedAt: now,
          status: 'AWAITING_APPROVAL',
          mode: 'standard',
          note: typeof args?.note === 'string' ? args.note : 'm0-probe',
          revision: 1,
          planHash: 'sha256:probe',
          steps: {},
        }
        const seq = appendPluginRecord(session, 'plugin:overdrive/run', { run: fakeRun })
        return {
          ok: true,
          seq: Number(seq),
          runId,
          anchor: String(info.anchor ?? ''),
          sessionId: String(session.id),
        }
      },
    }),
  )

  // 2. Probe: sessionProjections.stateOf
  disposers.push(
    ctx.tools.register({
      name: 'overdrive_probe_projection',
      description: 'M0 probe: read ctx.sessionProjections.stateOf(session, "overdrive").',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'count', 'runIds', 'sessionId'],
          properties: {
            ok: { type: 'boolean' },
            count: { type: 'number' },
            runIds: { type: 'array', items: { type: 'string' } },
            sessionId: { type: 'string' },
            runs: { type: 'object' },
          },
        },
        render(_args, value) {
          return [{
            type: 'text',
            text: `overdrive_probe_projection ok: count=${value.count}, sessionId=${value.sessionId}, runIds=[${value.runIds.join(', ')}]`,
          }]
        },
      },
      async execute(_args, exec) {
        const session = exec.agent?.session
        if (!session) throw new Error('exec.agent.session is missing')
        const state = ctx.sessionProjections.stateOf(session, 'overdrive')
        const runs = (state && typeof state === 'object' && state.runs && typeof state.runs === 'object')
          ? state.runs
          : {}
        const runIds = Object.keys(runs)
        return {
          ok: true,
          count: runIds.length,
          runIds,
          sessionId: String(session.id),
          runs: JSON.parse(JSON.stringify(runs)),
        }
      },
    }),
  )

  // 3. Probe: subagents.startActivation with agentOptions
  disposers.push(
    ctx.tools.register({
      name: 'overdrive_probe_subagent',
      description: 'M0 probe: spawn a subagent with agentOptions (default deepseek / deepseek-flash) and ask it to reply OK.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          provider: { type: 'string', description: 'LLM provider id (optional; defaults to deepseek or first available)' },
          model: { type: 'string', description: 'Model id (optional; defaults to deepseek-flash or first available)' },
          prompt: { type: 'string', description: 'Short prompt (default: 回复 OK)' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'provider', 'model', 'stopReason', 'text', 'childId'],
          properties: {
            ok: { type: 'boolean' },
            provider: { type: 'string' },
            model: { type: 'string' },
            stopReason: { type: 'string' },
            text: { type: 'string' },
            childId: { type: 'string' },
            diagnostic: { type: 'string' },
            availableModels: { type: 'array', items: { type: 'string' } },
          },
        },
        render(_args, value) {
          return [{
            type: 'text',
            text: `overdrive_probe_subagent: ok=${value.ok}, provider=${value.provider}, model=${value.model}, stopReason=${value.stopReason}, childId=${value.childId}, text=${JSON.stringify(value.text)}${value.diagnostic ? `, diagnostic=${value.diagnostic}` : ''}`,
          }]
        },
      },
      async execute(args, exec) {
        const session = exec.agent?.session
        if (!session) throw new Error('exec.agent.session is missing')

        // Discover catalog via ctx.llm
        const availableModels = []
        let fallbackProvider = 'deepseek'
        let fallbackModel = 'deepseek-flash'
        try {
          const providers = ctx.llm.listProviders() ?? []
          for (const p of providers) {
            const models = await ctx.llm.listModels(p.id)
            for (const m of models) {
              availableModels.push(`${m.provider}/${m.id}`)
            }
          }
          const flash = availableModels.find((x) => x.includes('deepseek-flash'))
          if (flash) {
            const [p, ...rest] = flash.split('/')
            fallbackProvider = p
            fallbackModel = rest.join('/')
          } else if (availableModels.length > 0) {
            const [p, ...rest] = availableModels[0].split('/')
            fallbackProvider = p
            fallbackModel = rest.join('/')
          }
        } catch {
          // Keep defaults if catalog query fails
        }

        const provider = (typeof args?.provider === 'string' && args.provider.trim())
          ? args.provider.trim()
          : fallbackProvider
        const model = (typeof args?.model === 'string' && args.model.trim())
          ? args.model.trim()
          : fallbackModel
        const promptText = (typeof args?.prompt === 'string' && args.prompt.trim())
          ? args.prompt.trim()
          : '只回复 OK，不要输出其他任何内容。'

        const activation = await ctx.subagents.startActivation({
          provider: 'spawn',
          label: 'overdrive-m0-probe',
          request: {
            parent: exec.agent,
            cwd: session.header?.cwd ?? process.cwd(),
            prompt: [{ type: 'text', text: promptText }],
            agentOptions: {
              provider,
              model,
            },
          },
          signal: exec.signal,
          delivery: 'caller',
        })

        try {
          const result = await activation.result
          const text = (result.output ?? [])
            .filter((b) => b && b.type === 'text')
            .map((b) => b.text)
            .join('\n')
            .trim()
          return {
            ok: result.stopReason === 'completed',
            provider,
            model,
            stopReason: String(result.stopReason ?? 'unknown'),
            text,
            childId: String(activation.childId),
            ...(result.diagnostic ? { diagnostic: String(result.diagnostic) } : {}),
            availableModels,
          }
        } finally {
          await activation.dispose()
        }
      },
    }),
  )

  // 4. Probe: ctx.jobs.start
  disposers.push(
    ctx.tools.register({
      name: 'overdrive_probe_job',
      description: 'M0 probe: start a 5-second background job via ctx.jobs.start with updateProgress and settle as completed.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          durationSec: { type: 'number', description: 'Duration in seconds (default 5)' },
          waitForSettlement: { type: 'boolean', description: 'If true, wait for the job to settle and report final status' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'jobId', 'listed', 'status'],
          properties: {
            ok: { type: 'boolean' },
            jobId: { type: 'string' },
            listed: { type: 'boolean' },
            status: { type: 'string' },
            detail: { type: 'string' },
          },
        },
        render(_args, value) {
          return [{
            type: 'text',
            text: `overdrive_probe_job: ok=${value.ok}, jobId=${value.jobId}, listed=${value.listed}, status=${value.status}${value.detail ? `, detail=${value.detail}` : ''}`,
          }]
        },
      },
      async execute(args, exec) {
        const session = exec.agent?.session
        if (!session) throw new Error('exec.agent.session is missing')
        const rawDur = typeof args?.durationSec === 'number' && Number.isFinite(args.durationSec) && args.durationSec > 0
          ? Math.min(30, args.durationSec)
          : 5
        const totalMs = Math.round(rawDur * 1000)
        const steps = 5
        const stepMs = Math.max(50, Math.round(totalMs / steps))

        const jobId = ctx.jobs.start({
          kind: 'overdrive',
          label: `Overdrive M0 Probe (${rawDur}s)`,
          owner: session.id,
          toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
          run(job) {
            const controller = new AbortController()
            const done = (async () => {
              try {
                for (let i = 1; i <= steps; i++) {
                  if (controller.signal.aborted) {
                    return { status: 'killed', detail: 'aborted' }
                  }
                  job.updateProgress(`${i}/${steps}`)
                  job.append(`probe tick ${i}/${steps}\n`, { channel: 'log' })
                  await new Promise((resolve) => {
                    const timer = setTimeout(resolve, stepMs)
                    const onAbort = () => {
                      clearTimeout(timer)
                      resolve()
                    }
                    if (controller.signal.aborted) {
                      clearTimeout(timer)
                      resolve()
                    } else {
                      controller.signal.addEventListener('abort', onAbort, { once: true })
                    }
                  })
                }
                if (controller.signal.aborted) {
                  return { status: 'killed', detail: 'aborted' }
                }
                return { status: 'completed', detail: 'm0 probe completed', result: 'm0-job-ok' }
              } catch (err) {
                return { status: 'failed', detail: String(err?.message ?? err) }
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

        const listed = ctx.jobs.list(session.id).some((j) => String(j.id) === String(jobId))
        let view = ctx.jobs.get(jobId, session.id)
        if (args?.waitForSettlement === true) {
          view = await ctx.jobs.wait(jobId, totalMs + 5000, session.id, exec.signal)
        }
        return {
          ok: listed && (args?.waitForSettlement ? view.status === 'completed' : true),
          jobId: String(jobId),
          listed,
          status: String(view.status),
          ...(view.detail ? { detail: String(view.detail) } : {}),
        }
      },
    }),
  )

  return () => {
    for (const d of disposers) {
      try {
        d?.()
      } catch {
        // ignore dispose errors
      }
    }
  }
}
