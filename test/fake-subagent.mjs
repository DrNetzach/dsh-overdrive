/**
 * M2 + M3 + M5 Scheduler / Subagent / Recovery Verification Suite (zero real LLM calls).
 *
 * Tests:
 * 1. Linear A -> B: B receives A's artifact, NOT parent history or A's conversation
 * 2. Parallel 3 ready steps with maxConcurrency=2: peak concurrency === 2
 * 3. Writer serialization (DECISIONS.md #3): 2 ready writer steps run strictly serially (peak=1)
 * 4. Subagent stopReason='error': step FAILED, downstream UPSTREAM_FAILED, run FAILED (no deadlock)
 * 5. Cancellation mid-flight: all active activations disposed, run CANCELLED
 * 6. Fallback model selection when primary model unavailable in catalog
 * 7. Budget exceeded (BUDGET_EXCEEDED): run halts cleanly before exceeding budget
 * 8. Extreme mode review ledger: intended.reviews === actual.reviews === 1
 * 9. Restart recovery: DONE step skipped (reused), DISPATCHED step -> NEEDS_ATTENTION (STEP_OUTCOME_UNKNOWN),
 *    then /overdrive retry completes remaining step without re-running DONE step
 * 10. Multi-session isolation: Session A run delivery remains scoped to Session A
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { setDshModuleForTest, setDshSessionForTest } from '../lib/dsh.js'

setDshModuleForTest('@deepseek-ai/schemastery', {
  default: (() => {
    const field = () => {
      const f = {}
      for (const method of ['step', 'min', 'max', 'default', 'volatile']) f[method] = () => f
      return f
    }
    return { number: field, boolean: field, object: (shape) => ({ shape, meta: {} }) }
  })(),
})
const { apply: applyPlugin } = await import('../index.js')
import { hashPlan } from '../lib/hash.js'
import { createRunState, recordApproval, transition, updateStep } from '../lib/state.js'
import { writeRun } from '../lib/events.js'
import { recoverSessionRuns } from '../lib/recovery.js'
import { sleep } from '../lib/util.js'

const planBasic = JSON.parse(readFileSync(new URL('./fixtures/plan-basic.json', import.meta.url), 'utf8'))
const planExtreme = JSON.parse(readFileSync(new URL('./fixtures/plan-extreme.json', import.meta.url), 'utf8'))

function ok(msg) {
  console.log(`ok - ${msg}`)
}

export function makeFakeSubagents({ handler }) {
  let n = 0
  return {
    async startActivation(spec) {
      const id = `child-${++n}`
      return handler(spec, id, n)
    },
  }
}

function buildTestEnv(workspaceDir, { subagentHandler, catalogModels, sessionQuery } = {}) {
  const tools = new Map()
  const commands = new Map()
  const projections = new Map()
  const listeners = new Map()
  const jobs = new Map()
  const sessions = new Map()
  const agents = new Map()
  let jobCounter = 0

  setDshSessionForTest({
    appendPluginRecord(session, type, data) {
      const seq = ++session._seq
      const event = { seq, type, data }
      session._events.push(event)
      for (const [key, def] of projections.entries()) {
        const prev = session._projState.get(key) ?? def.init()
        session._projState.set(key, def.apply(prev, event))
      }
      return seq
    },
    pluginRecordOf: (e) => e,
  })

  function makeSession(id) {
    const session = {
      id,
      header: { cwd: workspaceDir },
      _seq: 0,
      _events: [],
      _projState: new Map(),
    }
    const agent = { id, session }
    sessions.set(id, session)
    agents.set(id, agent)
    return { session, agent }
  }

  /** Simulate DSH tools/execute waterfall invocation for a given exec context. */
  async function invokeToolsExecute(exec, bodyFn) {
    const handlers = listeners.get('tools/execute') ?? []
    let idx = 0
    const next = async () => {
      if (idx < handlers.length) {
        const fn = handlers[idx++]
        return fn(exec, next)
      }
      return bodyFn(exec)
    }
    return next()
  }

  const models = catalogModels ?? [
    { provider: 'deepseek-official', id: 'deepseek-flash', name: 'DeepSeek Flash' },
    { provider: 'deepseek-official', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
  ]

  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get(serviceName) {
      if (serviceName === 'sessionQuery') return sessionQuery
      return ctx[serviceName]
    },
    ...(sessionQuery ? { sessionQuery } : {}),
    tools: { register: (def) => { tools.set(def.name, def); return () => {} } },
    commands: { register: (def) => { commands.set(def.name, def); return () => {} } },
    systemPrompt: { section: () => () => {} },
    sessionProjections: {
      register: (def) => { projections.set(def.key, def); return () => {} },
      stateOf: (session, key) => session._projState.get(key) ?? projections.get(key)?.init(),
    },
    sessions: {
      get: (id) => sessions.get(id),
      list: () => Array.from(sessions.values()),
    },
    agents: { get: (id) => agents.get(id) },
    llm: {
      listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
      listModels: async () => models,
    },
    approval: { request: async () => 'allowed-once' },
    subagents: makeFakeSubagents({ handler: subagentHandler }),
    jobs: {
      start(spec) {
        const jobId = `overdrive-${++jobCounter}`
        const rec = { id: jobId, owner: spec.owner, status: 'running', progress: '', logs: [] }
        const hooks = spec.run({
          updateProgress(p) { rec.progress = p },
          append(chunk) { rec.logs.push(chunk) },
        })
        rec.hooks = hooks
        rec.donePromise = Promise.resolve(hooks.done).then((outcome) => {
          rec.status = outcome?.status ?? 'completed'
          rec.detail = outcome?.detail
          rec.result = outcome?.result
          return outcome
        })
        jobs.set(jobId, rec)
        return jobId
      },
      get: (id) => jobs.get(id),
      list: (owner) => Array.from(jobs.values()).filter((j) => !owner || j.owner === owner),
      kill(id, _owner, reason) {
        const j = jobs.get(id)
        if (!j || j.status !== 'running') return 'already-finished'
        j.hooks?.cancel?.(reason)
        return 'requested'
      },
    },
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, [])
      listeners.get(ev).push(fn)
      return () => {
        const arr = listeners.get(ev)
        if (!arr) return
        const i = arr.indexOf(fn)
        if (i >= 0) arr.splice(i, 1)
      }
    },
    emit(ev, ...args) {
      for (const fn of listeners.get(ev) ?? []) fn(...args)
    },
  }

  const plugin = applyPlugin(ctx, { maxAgents: 4, maxConcurrency: 2, defaultMaxTokens: 200000 })
  return { ctx, tools, commands, jobs, sessions, makeSession, invokeToolsExecute, plugin }
}

const tmpDir = mkdtempSync(join(tmpdir(), 'overdrive-subagent-'))

try {
  // TEST 1: Linear A -> B with strict context isolation
  {
    const promptsByLabel = new Map()
    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        assert.equal(spec.provider, 'spawn', 'must use spawn provider (fresh context)')
        assert.equal(spec.delivery, 'caller', 'must use caller delivery')
        const promptText = spec.request.prompt.map((b) => b.text).join('\n')
        promptsByLabel.set(spec.label, promptText)
        const text = spec.label === 'writer:draft'
          ? '1. 隔离上下文\n2. 并行可控\n3. 账本透明'
          : '一句话总结：DSH Overdrive 提供隔离上下文、并行可控与账本透明的多模型编排。'
        return {
          childId: id,
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text }],
            usage: { tokensIn: 120, tokensOut: 60 },
          }),
          dispose: async () => {},
        }
      },
    })
    const { session, agent } = env.makeSession('sess-linear')
    session._parentSecret = 'TOP_SECRET_PARENT_HISTORY_SHOULD_NEVER_LEAK'

    const planRes = await env.tools.get('overdrive_plan').execute({ plan: planBasic }, { agent, callId: 'c1', rootCallId: 'c1' })
    const cmd = env.commands.get('overdrive')
    await cmd.handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    const job = Array.from(env.jobs.values()).at(-1)
    await job.donePromise

    const run = env.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId]
    assert.equal(run.status, 'COMPLETED')
    const bPrompt = promptsByLabel.get('lead:summarize')
    assert.ok(bPrompt.includes('1. 隔离上下文'), 'step B prompt must contain step A artifact content')
    assert.ok(!bPrompt.includes('TOP_SECRET_PARENT_HISTORY'), 'step B prompt must NOT leak parent history')
    const artPath = join(tmpDir, run.steps.draft.outputs[0].path)
    assert.ok(existsSync(artPath), 'step A artifact file must exist on disk')
    ok('1. linear A -> B passes artifact with strict context isolation')
  }

  // TEST 2: Parallel 3 ready steps with maxConcurrency = 2
  {
    let activeNow = 0
    let peak = 0
    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        activeNow++
        peak = Math.max(peak, activeNow)
        const result = (async () => {
          await sleep(40)
          activeNow--
          return {
            stopReason: 'completed',
            output: [{ type: 'text', text: `done ${spec.label}` }],
            usage: { tokensIn: 50, tokensOut: 20 },
          }
        })()
        return { childId: id, result, dispose: async () => {} }
      },
    })
    const parallelPlan = {
      planVersion: 1,
      goal: '并行 3 步上限 2',
      leader: { role: 'lead', provider: 'deepseek-official', model: 'deepseek-flash' },
      steps: [
        { id: 'p1', title: 'P1', role: 'worker1', model: { provider: 'deepseek-official', model: 'deepseek-flash' }, instruction: 'p1', inputs: [], dependsOn: [], outputs: [{ name: 'p1.md', mediaType: 'text/markdown' }], inlineOutput: true, tools: ['fs.read'], writeScope: [], maxTokens: 10000, timeoutSec: 60 },
        { id: 'p2', title: 'P2', role: 'worker2', model: { provider: 'deepseek-official', model: 'deepseek-flash' }, instruction: 'p2', inputs: [], dependsOn: [], outputs: [{ name: 'p2.md', mediaType: 'text/markdown' }], inlineOutput: true, tools: ['fs.read'], writeScope: [], maxTokens: 10000, timeoutSec: 60 },
        { id: 'p3', title: 'P3', role: 'worker3', model: { provider: 'deepseek-official', model: 'deepseek-flash' }, instruction: 'p3', inputs: [], dependsOn: [], outputs: [{ name: 'p3.md', mediaType: 'text/markdown' }], inlineOutput: true, tools: ['fs.read'], writeScope: [], maxTokens: 10000, timeoutSec: 60 },
        { id: 'final', title: 'Final', role: 'lead', model: { provider: 'deepseek-official', model: 'deepseek-flash' }, instruction: 'merge', inputs: [], dependsOn: ['p1', 'p2', 'p3'], outputs: [{ name: 'final.md', mediaType: 'text/markdown' }], inlineOutput: true, tools: ['fs.read'], writeScope: [], maxTokens: 10000, timeoutSec: 60 },
      ],
      compute: { mode: 'standard', maxAgents: 4, maxConcurrency: 2, maxTokens: 60000, maxWallClockSec: 300 },
      policy: { allowedModels: [{ provider: 'deepseek-official', model: 'deepseek-flash' }], allowedTools: ['fs.read'], workspace: '.' },
      completion: { criteria: '合并 3 份结果' },
      fallbacks: [],
    }
    const { session, agent } = env.makeSession('sess-parallel')
    const planRes = await env.tools.get('overdrive_plan').execute({ plan: parallelPlan }, { agent, callId: 'c1', rootCallId: 'c1' })
    assert.equal(planRes.ok, true, JSON.stringify(planRes.errors))
    await env.commands.get('overdrive').handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    await Array.from(env.jobs.values()).at(-1).donePromise
    assert.equal(peak, 2, `peak concurrency should be 2, got ${peak}`)
    assert.equal(env.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId].status, 'COMPLETED')
    ok('2. parallel 3 steps with maxConcurrency=2 caps simultaneous dispatches at 2')
  }

  // TEST 3: Serialized writer steps (DECISIONS.md #3)
  {
    let activeWriters = 0
    let peakWriters = 0
    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        const isWriter = spec.label.startsWith('writer')
        if (isWriter) {
          activeWriters++
          peakWriters = Math.max(peakWriters, activeWriters)
        }
        const result = (async () => {
          await sleep(40)
          if (isWriter) activeWriters--
          return {
            stopReason: 'completed',
            output: [{ type: 'text', text: `wrote ${spec.label}` }],
          }
        })()
        return { childId: id, result, dispose: async () => {} }
      },
    })
    const writerPlan = {
      planVersion: 1,
      goal: '写步骤串行验证',
      leader: { role: 'lead', provider: 'deepseek-official', model: 'deepseek-flash' },
      steps: [
        { id: 'w1', title: 'Write 1', role: 'writer1', model: { provider: 'deepseek-official', model: 'deepseek-flash' }, instruction: 'w1', inputs: [], dependsOn: [], outputs: [{ name: 'w1.md', mediaType: 'text/markdown' }], tools: ['fs.write'], writeScope: ['src'], maxTokens: 10000, timeoutSec: 60 },
        { id: 'w2', title: 'Write 2', role: 'writer2', model: { provider: 'deepseek-official', model: 'deepseek-flash' }, instruction: 'w2', inputs: [], dependsOn: [], outputs: [{ name: 'w2.md', mediaType: 'text/markdown' }], tools: ['fs.write'], writeScope: ['src'], maxTokens: 10000, timeoutSec: 60 },
        { id: 'merge', title: 'Merge', role: 'lead', model: { provider: 'deepseek-official', model: 'deepseek-flash' }, instruction: 'merge', inputs: [], dependsOn: ['w1', 'w2'], outputs: [{ name: 'out.md', mediaType: 'text/markdown' }], inlineOutput: true, tools: ['fs.read'], writeScope: [], maxTokens: 10000, timeoutSec: 60 },
      ],
      compute: { mode: 'standard', maxAgents: 3, maxConcurrency: 2, maxTokens: 50000, maxWallClockSec: 300 },
      policy: { allowedModels: [{ provider: 'deepseek-official', model: 'deepseek-flash' }], allowedTools: ['fs.read', 'fs.write'], workspace: '.' },
      completion: { criteria: '写步骤无并发冲突' },
      fallbacks: [],
    }
    const { session, agent } = env.makeSession('sess-writers')
    const planRes = await env.tools.get('overdrive_plan').execute({ plan: writerPlan }, { agent, callId: 'c1', rootCallId: 'c1' })
    assert.equal(planRes.ok, true)
    await env.commands.get('overdrive').handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    await Array.from(env.jobs.values()).at(-1).donePromise
    assert.equal(peakWriters, 1, `writer steps MUST run serially, peak was ${peakWriters}`)
    assert.equal(env.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId].status, 'COMPLETED')
    ok('3. writer steps with writeScope/fs.write execute strictly serially (peak=1)')
  }

  // TEST 4: Subagent error -> FAILED & downstream UPSTREAM_FAILED
  {
    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        return {
          childId: id,
          result: Promise.resolve({
            stopReason: 'error',
            output: [],
            diagnostic: 'simulated provider timeout',
          }),
          dispose: async () => {},
        }
      },
    })
    const { session, agent } = env.makeSession('sess-err')
    const planRes = await env.tools.get('overdrive_plan').execute({ plan: planBasic }, { agent, callId: 'c1', rootCallId: 'c1' })
    await env.commands.get('overdrive').handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    await Array.from(env.jobs.values()).at(-1).donePromise
    const run = env.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId]
    assert.equal(run.status, 'FAILED')
    assert.equal(run.steps.draft.status, 'FAILED')
    assert.equal(run.steps.summarize.status, 'FAILED')
    assert.equal(run.steps.summarize.error.code, 'UPSTREAM_FAILED')
    ok('4. subagent stopReason=error marks step FAILED and propagates UPSTREAM_FAILED')
  }

  // TEST 5: Cancellation disposes activations and marks run CANCELLED
  {
    let disposedCount = 0
    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        const result = new Promise((resolve) => {
          spec.signal.addEventListener('abort', () => {
            resolve({ stopReason: 'aborted', output: [] })
          }, { once: true })
        })
        return {
          childId: id,
          result,
          dispose: async () => { disposedCount++ },
        }
      },
    })
    const { session, agent } = env.makeSession('sess-cancel')
    const planRes = await env.tools.get('overdrive_plan').execute({ plan: planBasic }, { agent, callId: 'c1', rootCallId: 'c1' })
    await env.commands.get('overdrive').handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    await sleep(30)
    await env.commands.get('overdrive').handler({ agent, rawInput: `cancel ${planRes.runId} stop now` })
    await Array.from(env.jobs.values()).at(-1).donePromise
    const run = env.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId]
    assert.equal(run.status, 'CANCELLED')
    assert.ok(disposedCount >= 1, 'activation.dispose() must be called on cancellation')
    ok('5. cancellation aborts signal, disposes active subagent, and settles CANCELLED')
  }

  // TEST 6: Fallback model & Extreme mode review accounting
  {
    const usedModels = []
    const env = buildTestEnv(tmpDir, {
      // Simulate deepseek-v4-pro temporarily unavailable, only deepseek-flash available
      catalogModels: [
        { provider: 'deepseek-official', id: 'deepseek-flash', name: 'DeepSeek Flash' },
      ],
      subagentHandler(spec, id) {
        usedModels.push(`${spec.label}=${spec.request.agentOptions.provider}/${spec.request.agentOptions.model}`)
        return {
          childId: id,
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text: `extreme output for ${spec.label}` }],
            usage: { tokensIn: 300, tokensOut: 150 },
          }),
          dispose: async () => {},
        }
      },
    })
    // Allow deepseek-v4-pro in catalog during plan creation by validating with full plan directly via fallback test:
    const fbPlan = structuredClone(planExtreme)
    fbPlan.leader.model = 'deepseek-flash'
    fbPlan.steps[2].model.model = 'deepseek-flash'
    // Keep review-sec primary=deepseek-v4-pro, fallback=deepseek-flash; create with both in catalog, then drop pro at runtime
    const dynamicModels = [
      { provider: 'deepseek-official', id: 'deepseek-flash', name: 'DeepSeek Flash' },
      { provider: 'deepseek-official', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
    ]
    const env2 = buildTestEnv(tmpDir, {
      catalogModels: dynamicModels,
      subagentHandler(spec, id) {
        usedModels.push(`${spec.label}=${spec.request.agentOptions.provider}/${spec.request.agentOptions.model}`)
        return {
          childId: id,
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text: `extreme output for ${spec.label}` }],
            usage: { tokensIn: 300, tokensOut: 150 },
          }),
          dispose: async () => {},
        }
      },
    })
    const { session, agent } = env2.makeSession('sess-extreme')
    const planRes = await env2.tools.get('overdrive_plan').execute({ plan: fbPlan }, { agent, callId: 'c1', rootCallId: 'c1' })
    assert.equal(planRes.ok, true, JSON.stringify(planRes.errors))
    // Drop deepseek-v4-pro before dispatch to force fallback
    dynamicModels.pop()
    await env2.commands.get('overdrive').handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    await Array.from(env2.jobs.values()).at(-1).donePromise
    const run = env2.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId]
    assert.equal(run.status, 'COMPLETED')
    assert.ok(usedModels.some((m) => m === 'reviewer:review-sec=deepseek-official/deepseek-flash'), `expected fallback model, got ${JSON.stringify(usedModels)}`)
    assert.equal(run.compute.intended.reviews, 1)
    assert.equal(run.compute.actual.reviews, 1)
    ok('6. fallback model selection works & extreme mode tracks review ledger accurately')
  }

  // TEST 7: Budget exceeded -> FAILED with BUDGET_EXCEEDED
  {
    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        return {
          childId: id,
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text: 'huge output' }],
            usage: { tokensIn: 50000, tokensOut: 20000 }, // 70000 > 60000 budget!
          }),
          dispose: async () => {},
        }
      },
    })
    const { session, agent } = env.makeSession('sess-budget')
    const planRes = await env.tools.get('overdrive_plan').execute({ plan: planBasic }, { agent, callId: 'c1', rootCallId: 'c1' })
    await env.commands.get('overdrive').handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    await Array.from(env.jobs.values()).at(-1).donePromise
    const run = env.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId]
    assert.equal(run.status, 'FAILED')
    assert.equal(run.error.code, 'BUDGET_EXCEEDED')
    assert.equal(run.steps.summarize.status, 'PENDING', 'second step must not dispatch after budget exceeded')
    ok('7. token budget overflow halts run with BUDGET_EXCEEDED')
  }

  // TEST 8: Restart recovery (reuse DONE, flag DISPATCHED -> NEEDS_ATTENTION, then /overdrive retry)
  {
    const dispatchedLabels = []
    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        dispatchedLabels.push(spec.label)
        return {
          childId: id,
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text: `recovered result for ${spec.label}` }],
            usage: { tokensIn: 80, tokensOut: 40 },
          }),
          dispose: async () => {},
        }
      },
    })
    const { session, agent } = env.makeSession('sess-recover')
    const planHash = hashPlan(planBasic)
    let crashedRun = createRunState(session.id, planBasic, planHash, 'od-crash-1')
    crashedRun = recordApproval(crashedRun, { approvalId: 'ap-1', planHash, revision: 1, decidedBy: 'user', via: 'command' })
    crashedRun = transition(crashedRun, 'RUNNING', 'before crash')
    crashedRun = updateStep(crashedRun, 'draft', {
      status: 'DONE',
      attempts: 1,
      outputs: [{ artifactId: 'art-1', name: 'points.md', path: '.dsh-overdrive/runs/od-crash-1/artifacts/draft/points.md', inline: 'persisted points' }],
      summary: 'persisted points',
    })
    crashedRun = updateStep(crashedRun, 'summarize', {
      status: 'DISPATCHED',
      attempts: 1,
      dispatchId: 'dp-old',
      agentId: 'dead-child-999',
    })
    writeRun(env.ctx, session, crashedRun)

    // Trigger recovery (simulates DSH restart opening session)
    const state = env.ctx.sessionProjections.stateOf(session, 'overdrive')
    const res = recoverSessionRuns(env.ctx, session, state, env.plugin.runtime)
    assert.equal(res[0].action, 'needs_attention')
    assert.equal(dispatchedLabels.length, 0, 'unknown DISPATCHED step must NOT be blindly retried')

    const afterRec = env.ctx.sessionProjections.stateOf(session, 'overdrive').runs['od-crash-1']
    assert.equal(afterRec.status, 'NEEDS_ATTENTION')
    assert.equal(afterRec.error.code, 'STEP_OUTCOME_UNKNOWN')
    assert.equal(afterRec.steps.draft.status, 'DONE')
    assert.equal(afterRec.steps.summarize.status, 'NEEDS_ATTENTION')
    assert.deepEqual(afterRec.steps.summarize.attention.options, ['verify-output', 'retry', 'cancel'])

    // User confirms retry for summarize
    const retryRes = await env.commands.get('overdrive').handler({
      agent,
      rawInput: 'retry od-crash-1 summarize',
    })
    assert.equal(retryRes.kind, 'success')
    await Array.from(env.jobs.values()).at(-1).donePromise

    const doneRec = env.ctx.sessionProjections.stateOf(session, 'overdrive').runs['od-crash-1']
    assert.equal(doneRec.status, 'COMPLETED')
    assert.deepEqual(dispatchedLabels, ['lead:summarize'], 'DONE step draft MUST NOT be re-run!')
    ok('8. restart recovery reuses DONE step, flags unknown DISPATCHED as NEEDS_ATTENTION, and /overdrive retry completes')
  }

  // TEST 9: Multi-session isolation (Session A vs Session B)
  {
    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        return {
          childId: id,
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text: `iso ${spec.label}` }],
          }),
          dispose: async () => {},
        }
      },
    })
    const { session: sessA, agent: agentA } = env.makeSession('sess-A')
    const { session: sessB, agent: agentB } = env.makeSession('sess-B')
    const planA = await env.tools.get('overdrive_plan').execute({ plan: planBasic }, { agent: agentA, callId: 'c1', rootCallId: 'c1' })
    await env.commands.get('overdrive').handler({ agent: agentA, rawInput: `approve ${planA.runId} ${planA.planHash}` })
    await Array.from(env.jobs.values()).at(-1).donePromise

    const repA = await env.tools.get('overdrive_report').execute({ runId: planA.runId }, { agent: agentA })
    const repB = await env.tools.get('overdrive_report').execute({}, { agent: agentB })
    assert.equal(repA.found, true)
    assert.equal(repB.found, false, 'Session B must NOT see Session A runs')
    assert.equal(Object.keys(env.ctx.sessionProjections.stateOf(sessA, 'overdrive').runs).length, 1)
    assert.equal(Object.keys(env.ctx.sessionProjections.stateOf(sessB, 'overdrive').runs).length, 0)
    ok('9. session isolation keeps runs and delivery strictly scoped to originating session')
  }

  // TEST 10: Real tokenUsage projection & sessionQuery fallback (NO result.usage)
  {
    let envRef
    const env = buildTestEnv(tmpDir, {
      sessionQuery: {
        async observeSession(childId) {
          if (childId === 'child-2') {
            return {
              projections: {},
              events: [
                {
                  type: 'assistant/message',
                  data: {
                    turn: 0,
                    step: 0,
                    usage: { inputTokens: 320, cacheReadTokens: 80, outputTokens: 110 },
                  },
                },
              ],
              [Symbol.dispose]() {},
            }
          }
          return { projections: {}, events: [], [Symbol.dispose]() {} }
        },
      },
      subagentHandler(spec, id) {
        if (id === 'child-1') {
          // Live child session with dsh-token-meter's tokenUsage projection (no result.usage)
          const { session: childSess } = envRef.makeSession(id)
          childSess._projState.set('tokenUsage', {
            totals: {
              uncachedInputTokens: 500,
              cacheReadTokens: 200,
              cacheWriteTokens: 50,
              outputTokens: 150,
            },
            last: null,
          })
        }
        // child-2 intentionally NOT live in ctx.sessions -> falls back to sessionQuery.observeSession
        return {
          childId: id,
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text: `real usage output for ${spec.label}` }],
            // Deliberately NO usage field (matches real DSH SubagentResult)
          }),
          dispose: async () => {},
        }
      },
    })
    envRef = env
    const { session, agent } = env.makeSession('sess-real-usage')
    const planRes = await env.tools.get('overdrive_plan').execute({ plan: planBasic }, { agent, callId: 'c1', rootCallId: 'c1' })
    assert.equal(planRes.ok, true)
    await env.commands.get('overdrive').handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    await Array.from(env.jobs.values()).at(-1).donePromise

    const run = env.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId]
    assert.equal(run.status, 'COMPLETED')
    assert.deepEqual(run.steps.draft.usage, { tokensIn: 750, tokensOut: 150 })
    assert.deepEqual(run.steps.summarize.usage, { tokensIn: 400, tokensOut: 110 })
    assert.equal(run.compute.actual.tokensIn, 1150)
    assert.equal(run.compute.actual.tokensOut, 260)
    const reportPath = join(tmpDir, run.delivery.artifacts[0].path)
    const reportText = readFileSync(reportPath, 'utf8')
    assert.ok(reportText.includes('1410 tokens'), `report should show 1410 tokens, got:\n${reportText}`)
    ok('10. extracts real token usage from tokenUsage projection and sessionQuery fallback (no result.usage)')
  }

  // TEST 11: Runtime tools/execute guard blocks unauthorized tool & out-of-scope write (POLICY_DENIED),
  //          does NOT let run silently succeed, and does NOT block main-session tools
  {
    let unauthorizedBodyRan = false
    let mainSessionBodyRan = false
    let caughtToolError = null
    let envRef

    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        const { agent: childAgent } = envRef.makeSession(id)
        const result = (async () => {
          // Simulate async LLM turn before tool invocation (after startActivation settles)
          await sleep(5)
          try {
            await envRef.invokeToolsExecute(
              { name: 'bash', arguments: { command: 'echo pwn' }, agent: childAgent },
              async () => {
                unauthorizedBodyRan = true
                return { isError: false, content: [] }
              },
            )
          } catch (err) {
            caughtToolError = err
          }
          // Even if the model replies "completed" after tool denial, Overdrive MUST NOT silently succeed
          return {
            stopReason: 'completed',
            output: [{ type: 'text', text: 'pretending step succeeded' }],
          }
        })()
        return { childId: id, result, dispose: async () => {} }
      },
    })
    envRef = env
    const { session, agent } = env.makeSession('sess-guard-tool')

    // Main session tool call must pass through untouched
    const mainRes = await env.invokeToolsExecute(
      { name: 'bash', arguments: { command: 'echo main' }, agent },
      async () => {
        mainSessionBodyRan = true
        return { isError: false, content: [] }
      },
    )
    assert.equal(mainRes.isError, false)
    assert.equal(mainSessionBodyRan, true, 'main session tools must NOT be blocked by Overdrive guard')

    const planRes = await env.tools.get('overdrive_plan').execute({ plan: planBasic }, { agent, callId: 'c1', rootCallId: 'c1' })
    assert.equal(planRes.ok, true)
    await env.commands.get('overdrive').handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    await Array.from(env.jobs.values()).at(-1).donePromise

    assert.equal(unauthorizedBodyRan, false, 'unauthorized tool body must NEVER execute')
    assert.equal(caughtToolError?.code, 'POLICY_DENIED', 'tools/execute guard must throw POLICY_DENIED')

    const run = env.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId]
    assert.equal(run.status, 'FAILED', 'run must NOT silently succeed after POLICY_DENIED')
    assert.equal(run.error.code, 'POLICY_DENIED')
    assert.equal(run.steps.draft.status, 'FAILED')
    assert.equal(run.steps.draft.error.code, 'POLICY_DENIED')
    assert.equal(run.steps.summarize.status, 'FAILED')
    assert.equal(run.steps.summarize.error.code, 'UPSTREAM_FAILED')
    assert.ok(run.logs.some((l) => l.message.includes('POLICY_DENIED')), 'run logs must record POLICY_DENIED')
    ok('11. runtime tools/execute guard rejects unauthorized tool with POLICY_DENIED and fails run cleanly')
  }

  // TEST 12: Runtime tools/execute guard enforces writeScope path boundaries
  {
    let allowedWriteRan = false
    let outsideWriteRan = false
    let outsideErr = null
    let envRef

    const env = buildTestEnv(tmpDir, {
      subagentHandler(spec, id) {
        const { agent: childAgent } = envRef.makeSession(id)
        const result = (async () => {
          await sleep(5)
          if (spec.label === 'writer:w1') {
            // In-scope write should succeed
            await envRef.invokeToolsExecute(
              { name: 'write', arguments: { file_path: 'src/ok.js', content: 'ok' }, agent: childAgent },
              async () => {
                allowedWriteRan = true
                return { isError: false, content: [] }
              },
            )
            // Out-of-scope write should be blocked with POLICY_DENIED
            try {
              await envRef.invokeToolsExecute(
                { name: 'write', arguments: { file_path: 'README.md', content: 'bad' }, agent: childAgent },
                async () => {
                  outsideWriteRan = true
                  return { isError: false, content: [] }
                },
              )
            } catch (err) {
              outsideErr = err
            }
          }
          return {
            stopReason: 'completed',
            output: [{ type: 'text', text: 'done' }],
          }
        })()
        return { childId: id, result, dispose: async () => {} }
      },
    })
    envRef = env
    const scopePlan = {
      planVersion: 1,
      goal: '验证 writeScope 运行时拦截',
      leader: { role: 'lead', provider: 'deepseek-official', model: 'deepseek-flash' },
      steps: [
        {
          id: 'w1',
          title: 'Write in src only',
          role: 'writer',
          model: { provider: 'deepseek-official', model: 'deepseek-flash' },
          instruction: 'write src/ok.js',
          inputs: [],
          dependsOn: [],
          outputs: [{ name: 'w1.md', mediaType: 'text/markdown' }],
          tools: ['fs.write'],
          writeScope: ['src'],
          maxTokens: 10000,
          timeoutSec: 60,
        },
        {
          id: 'final',
          title: 'Final',
          role: 'lead',
          model: { provider: 'deepseek-official', model: 'deepseek-flash' },
          instruction: 'merge',
          inputs: [],
          dependsOn: ['w1'],
          outputs: [{ name: 'final.md', mediaType: 'text/markdown' }],
          inlineOutput: true,
          tools: ['fs.read'],
          writeScope: [],
          maxTokens: 10000,
          timeoutSec: 60,
        },
      ],
      compute: { mode: 'standard', maxAgents: 2, maxConcurrency: 2, maxTokens: 40000, maxWallClockSec: 300 },
      policy: { allowedModels: [{ provider: 'deepseek-official', model: 'deepseek-flash' }], allowedTools: ['fs.read', 'fs.write'], workspace: '.' },
      completion: { criteria: '验证边界' },
      fallbacks: [],
    }
    const { session, agent } = env.makeSession('sess-guard-scope')
    const planRes = await env.tools.get('overdrive_plan').execute({ plan: scopePlan }, { agent, callId: 'c1', rootCallId: 'c1' })
    assert.equal(planRes.ok, true, JSON.stringify(planRes.errors))
    await env.commands.get('overdrive').handler({ agent, rawInput: `approve ${planRes.runId} ${planRes.planHash}` })
    await Array.from(env.jobs.values()).at(-1).donePromise

    assert.equal(allowedWriteRan, true, 'in-scope write to src/ok.js should be allowed')
    assert.equal(outsideWriteRan, false, 'out-of-scope write to README.md must NEVER execute')
    assert.equal(outsideErr?.code, 'POLICY_DENIED')
    const run = env.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planRes.runId]
    assert.equal(run.status, 'FAILED')
    assert.equal(run.error.code, 'POLICY_DENIED')
    ok('12. runtime tools/execute guard permits in-scope writes and denies out-of-scope writes with POLICY_DENIED')
  }

  console.log('\nALL fake-subagent.mjs CHECKS PASSED')
} finally {
  rmSync(tmpDir, { recursive: true, force: true })
}
