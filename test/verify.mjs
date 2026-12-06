/**
 * M1 + Host Unit Verification Suite (fake ctx, zero real LLM calls).
 *
 * Covers:
 * - Plan validation (all 12 rules: version, goal, DAG cycle, single lead terminal,
 *   dangling steps, allowedModels/catalog, allowedTools, writeScope traversal,
 *   maxAgents/maxConcurrency, maxTokens sum, extreme mode reviewer requirement, fallbacks)
 * - Canonical JSON & SHA-256 planHash determinism
 * - Immutable RunState transitions
 * - Session projection apply (whole-value rule + reference identity on unrelated events)
 * - overdrive_plan -> AWAITING_APPROVAL, 0 subagents dispatched before approval
 * - Approval via tool (overdrive_start) & via command (/overdrive approve), idempotency
 * - Tampered planHash rejection -> NEEDS_ATTENTION (0 dispatches)
 * - Reject & cancel commands -> CANCELLED
 * - Upgrade to extreme mode -> new revision + AWAITING_APPROVAL
 * - Session restart persistence simulation (replay plugin:overdrive/run records)
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { canonicalize, hashPlan } from '../lib/hash.js'
import { validatePlan } from '../lib/plan.js'
import { resolveConfig } from '../lib/config.js'
import { cleanInlineOutput } from '../lib/dispatch.js'
import { setDshModuleForTest, setDshSessionForTest } from '../lib/dsh.js'

// The Host Config schema imports the Host's Schemastery; tests do not need a
// real schema, only a module that can build one.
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
const { Config } = await import('../lib/config-schema.js')
const { apply: applyPlugin } = await import('../index.js')

function ok(msg) {
  console.log(`ok - ${msg}`)
}

const planBasic = JSON.parse(readFileSync(new URL('./fixtures/plan-basic.json', import.meta.url), 'utf8'))
const planExtreme = JSON.parse(readFileSync(new URL('./fixtures/plan-extreme.json', import.meta.url), 'utf8'))

// 1. Canonical JSON & Hash
{
  const a = { b: 1, a: [2, { y: true, x: null }], c: undefined }
  const b = { a: [2, { x: null, y: true }], b: 1 }
  assert.equal(canonicalize(a), canonicalize(b))
  assert.equal(hashPlan(a), hashPlan(b))
  assert.ok(hashPlan(a).startsWith('sha256:'))
  ok('canonicalize & hashPlan are deterministic and key-order independent')
}

// 1b. Volatile settings: config facade stays live
{
  assert.ok(Config && Config.shape && Config.shape.maxSteps, 'Config schema declares maxSteps')
  let liveMaxSteps = 1
  const liveConfig = resolveConfig({
    maxSteps: { get: () => liveMaxSteps },
    maxAgents: { get: () => 4 },
    probes: { get: () => false },
  })
  assert.equal(liveConfig.maxSteps, 1)
  assert.equal(validatePlan(planBasic, liveConfig).ok, false, 'maxSteps=1 rejects the 2-step fixture')
  liveMaxSteps = 12
  assert.equal(liveConfig.maxSteps, 12, 'volatile config getter is read live')
  assert.equal(validatePlan(planBasic, liveConfig).ok, true, 'maxSteps=12 accepts the fixture')
  ok('resolveConfig returns a live getter facade for volatile settings')
}

// 2. Plan Validation (12 rules)
{
  const resBasic = validatePlan(planBasic)
  assert.equal(resBasic.ok, true, `plan-basic should be valid: ${JSON.stringify(resBasic.errors)}`)
  const resExtreme = validatePlan(planExtreme)
  assert.equal(resExtreme.ok, true, `plan-extreme should be valid: ${JSON.stringify(resExtreme.errors)}`)

  // Rule 1: bad planVersion & empty goal
  let p = structuredClone(planBasic)
  p.planVersion = 2
  p.goal = ''
  let r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('planVersion')))
  assert.ok(r.errors.some((e) => e.includes('goal')))

  // Rule 2: cycle detection
  p = structuredClone(planBasic)
  p.steps[0].dependsOn = ['summarize']
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('环')))

  // Rule 3: terminal step must have role === 'lead'
  p = structuredClone(planBasic)
  p.steps[1].role = 'writer'
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('lead')))

  // Rule 4: dangling step rejected
  p = structuredClone(planBasic)
  p.steps.push({ ...structuredClone(planBasic.steps[0]), id: 'dangling', dependsOn: [] })
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('恰好有一个最终步骤')))

  // Rule 5: model outside allowedModels rejected
  p = structuredClone(planBasic)
  p.steps[0].model = { provider: 'openai', model: 'gpt-99' }
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('allowedModels')))

  // Rule 6: tool outside allowedTools rejected
  p = structuredClone(planBasic)
  p.steps[0].tools = ['shell.exec']
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('allowedTools')))

  // Rule 7: writeScope traversal & absolute path rejected
  p = structuredClone(planBasic)
  p.steps[0].writeScope = ['../escape', '/etc/passwd', 'C:\\Windows']
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.filter((e) => e.includes('writeScope')).length >= 3)

  // Rule 8 & 9: maxAgents / maxConcurrency limits
  p = structuredClone(planBasic)
  p.compute.maxAgents = 1
  p.compute.maxConcurrency = 2
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('maxAgents') || e.includes('角色数')))
  assert.ok(r.errors.some((e) => e.includes('maxConcurrency')))

  // Rule 10: step maxTokens sum > compute.maxTokens
  p = structuredClone(planBasic)
  p.compute.maxTokens = 30000
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('maxTokens')))

  // Rule 11: extreme mode without review* role rejected
  p = structuredClone(planBasic)
  p.compute.mode = 'extreme'
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('extreme') || e.includes('review')))

  // Rule 12: fallback forStep missing or model not allowed
  p = structuredClone(planBasic)
  p.fallbacks = [{ forStep: 'nonexistent', provider: 'x', model: 'y' }]
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('forStep')))
  assert.ok(r.errors.some((e) => e.includes('替补模型')))

  // Output-tool consistency: non-empty outputs without write tool require inlineOutput: true
  p = structuredClone(planBasic)
  delete p.steps[0].inlineOutput
  r = validatePlan(p)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => e.includes('inlineOutput')))
  p.steps[0].tools = ['fs.read', 'fs.write']
  r = validatePlan(p)
  assert.equal(r.ok, true, `step with write tool should pass without inlineOutput: ${JSON.stringify(r.errors)}`)

  ok('validatePlan enforces all 12 rules + output-tool inlineOutput consistency cleanly')
}

// 2b. Inline output meta-commentary cleanup
{
  const polluted = [
    '由于本步骤的权限范围是 `tools=[fs.read]`，我没有写文件的权限，因此按任务允许的另一种方式，直接返回交付内容（即为 `points.md` 的内容）：',
    '',
    '```markdown',
    '# DSH Overdrive 亮点',
    '',
    '- **多模型 DAG 编排**：明确依赖、可并行、唯一 lead 汇总。',
    '- **先审批后执行**：白名单与预算硬约束。',
    '```',
    '',
    '摘要（≤500 字符）：已按要求产出 2 条亮点。受 `tools=[fs.read]` 限制，写操作未执行。',
  ].join('\n')
  const cleaned = cleanInlineOutput(polluted)
  assert.ok(cleaned.startsWith('# DSH Overdrive 亮点'), `expected clean heading, got: ${cleaned}`)
  assert.ok(!cleaned.includes('没有写文件的权限'), 'preamble must be stripped')
  assert.ok(!cleaned.includes('摘要（≤500'), 'summary footer must be stripped')
  assert.ok(!cleaned.startsWith('```'), 'outer markdown fence must be unwrapped')

  const alreadyClean = '1. 隔离上下文\n2. 并行可控'
  assert.equal(cleanInlineOutput(alreadyClean), alreadyClean)
  ok('cleanInlineOutput strips permission meta-explanations while preserving clean deliverables')
}

// 3. Build Fake Host Context & Session
function createFakeHost(workspaceDir, { approvalOutcome = 'allowed-once', subagentHandler } = {}) {
  const tools = new Map()
  const commands = new Map()
  const projections = new Map()
  const promptSections = []
  const listeners = new Map()
  const jobs = new Map()
  const sessions = new Map()
  const agents = new Map()
  let jobCounter = 0
  let dispatchCount = 0

  // Mock @deepseek-ai/dsh-session
  setDshSessionForTest({
    appendPluginRecord(session, type, data) {
      const seq = ++session._seq
      const event = { seq, type, data }
      session._events.push(event)
      // Synchronously fold all registered projections
      for (const [key, def] of projections.entries()) {
        const prev = session._projState.get(key) ?? def.init()
        const next = def.apply(prev, event)
        session._projState.set(key, next)
      }
      return seq
    },
    pluginRecordOf(event) {
      return event
    },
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

  function replaySession(oldSession) {
    // Simulates DSH restart: fresh projection state rebuilt solely from session._events
    const fresh = {
      id: oldSession.id,
      header: oldSession.header,
      _seq: oldSession._seq,
      _events: structuredClone(oldSession._events),
      _projState: new Map(),
    }
    for (const [key, def] of projections.entries()) {
      let state = def.init()
      for (const ev of fresh._events) {
        state = def.apply(state, ev)
      }
      fresh._projState.set(key, state)
    }
    const agent = { id: fresh.id, session: fresh }
    sessions.set(fresh.id, fresh)
    agents.set(fresh.id, agent)
    return { session: fresh, agent }
  }

  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    tools: {
      register(def) {
        tools.set(def.name, def)
        return () => tools.delete(def.name)
      },
    },
    commands: {
      register(def) {
        commands.set(def.name, def)
        return () => commands.delete(def.name)
      },
    },
    systemPrompt: {
      section(def) {
        promptSections.push(def)
        return () => {}
      },
    },
    sessionProjections: {
      register(def) {
        projections.set(def.key, def)
        return () => projections.delete(def.key)
      },
      stateOf(session, key) {
        const def = projections.get(key)
        if (!def) return undefined
        return session._projState.get(key) ?? def.init()
      },
    },
    sessions: {
      get: (id) => sessions.get(id),
      list: () => Array.from(sessions.values()),
    },
    agents: {
      get: (id) => agents.get(id),
    },
    llm: {
      listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
      listModels: async () => [
        { provider: 'deepseek-official', id: 'deepseek-flash', name: 'DeepSeek Flash' },
        { provider: 'deepseek-official', id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
      ],
    },
    approval: {
      async request() {
        return approvalOutcome
      },
    },
    subagents: {
      async startActivation(spec) {
        dispatchCount++
        if (subagentHandler) return subagentHandler(spec)
        return {
          childId: `child-${dispatchCount}`,
          messageId: `msg-${dispatchCount}`,
          result: Promise.resolve({
            stopReason: 'completed',
            output: [{ type: 'text', text: `result for ${spec.label}` }],
            usage: { tokensIn: 100, tokensOut: 50 },
          }),
          dispose: async () => {},
        }
      },
    },
    jobs: {
      start(spec) {
        const jobId = `overdrive-job-${++jobCounter}`
        const logs = []
        const record = {
          id: jobId,
          owner: spec.owner,
          status: 'running',
          progress: '',
          logs,
          hooks: null,
          donePromise: null,
        }
        const handle = {
          updateProgress(p) { record.progress = p },
          append(chunk) { logs.push(chunk) },
        }
        const hooks = spec.run(handle)
        record.hooks = hooks
        record.donePromise = Promise.resolve(hooks.done).then((outcome) => {
          record.status = outcome?.status ?? 'completed'
          record.detail = outcome?.detail
          record.result = outcome?.result
          return outcome
        })
        jobs.set(jobId, record)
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
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
      return () => {}
    },
    emit(event, ...args) {
      for (const fn of listeners.get(event) ?? []) fn(...args)
    },
  }

  return {
    ctx,
    tools,
    commands,
    projections,
    promptSections,
    jobs,
    makeSession,
    replaySession,
    getDispatchCount: () => dispatchCount,
  }
}

const tmpDir = mkdtempSync(join(tmpdir(), 'overdrive-verify-'))
try {
  // 4. Test M1 full lifecycle: plan -> tamper reject -> reject -> approve (idempotent) -> restart persistence
  const host = createFakeHost(tmpDir)
  applyPlugin(host.ctx, {})

  assert.ok(host.projections.has('overdrive'), 'overdrive projection registered')
  assert.ok(host.tools.has('overdrive_plan'), 'overdrive_plan registered')
  assert.ok(host.tools.has('overdrive_start'), 'overdrive_start registered')
  assert.ok(host.tools.has('overdrive_status'), 'overdrive_status registered')
  assert.ok(host.tools.has('overdrive_report'), 'overdrive_report registered')
  assert.ok(host.tools.has('overdrive_cancel'), 'overdrive_cancel registered')
  assert.ok(host.commands.has('overdrive'), '/overdrive command registered')
  assert.ok(host.promptSections.some((s) => s.name === 'overdrive:policy'), 'systemPrompt policy registered')
  ok('Host plugin registers projection, 5 tools, /overdrive command, and policy section')

  // Projection reference stability on unrelated event
  {
    const def = host.projections.get('overdrive')
    const initState = def.init()
    const same = def.apply(initState, { type: 'assistant/text', data: {} })
    assert.equal(same, initState, 'unrelated event MUST return exact same state reference')
    ok('projection apply preserves reference identity for unrelated events')
  }

  const { session, agent } = host.makeSession('sess-m1-1')
  const planTool = host.tools.get('overdrive_plan')
  const startTool = host.tools.get('overdrive_start')
  const statusTool = host.tools.get('overdrive_status')
  const reportTool = host.tools.get('overdrive_report')
  const overdriveCmd = host.commands.get('overdrive')

  // 4a. overdrive_plan creates AWAITING_APPROVAL, 0 subagents dispatched
  const planned = await planTool.execute({ plan: planBasic }, { agent, callId: 'c1', rootCallId: 'c1' })
  assert.equal(planned.ok, true)
  assert.ok(planned.runId.startsWith('od-'))
  assert.ok(planned.planHash.startsWith('sha256:'))
  assert.equal(host.getDispatchCount(), 0, 'zero subagents before approval')
  const meta = planTool.output.presentationMeta({ plan: planBasic }, planned)
  assert.equal(meta.runId, planned.runId)
  assert.equal(meta.planHash, planned.planHash)
  ok('overdrive_plan creates AWAITING_APPROVAL snapshot with presentationMeta and 0 dispatches')

  // 4b. Tampered planHash -> rejected & marked NEEDS_ATTENTION, 0 dispatches
  {
    const editable = structuredClone(planBasic)
    editable.policy.allowedModels.push({ provider: 'deepseek-official', model: 'deepseek-v4-pro' })
    const draft = await planTool.execute({ plan: editable }, { agent })
    assert.equal(draft.ok, true)
    const command = { agent, rawInput: `leader ${draft.runId} ${draft.planHash} 1` }
    const originalRequest = host.ctx.approval.request
    host.ctx.approval.request = async () => {
      assert.equal((await overdriveCmd.handler(command)).kind, 'success')
      return 'allowed-once'
    }
    try {
      const stale = await startTool.execute({ runId: draft.runId, planHash: draft.planHash }, { agent })
      assert.equal(stale.ok, false)
    } finally {
      host.ctx.approval.request = originalRequest
    }
    const edited = host.ctx.sessionProjections.stateOf(session, 'overdrive').runs[draft.runId]
    assert.equal(edited.revision, 2)
    assert.equal(edited.plan.leader.model, 'deepseek-v4-pro')
    assert.equal(edited.steps.summarize.model.model, edited.plan.leader.model)
    assert.equal(edited.planHash, hashPlan(edited.plan))
    assert.equal(edited.approval, null)
    assert.equal((await overdriveCmd.handler(command)).kind, 'error')
    assert.equal(host.getDispatchCount(), 0)
    ok('leader revision invalidates pending approval and cannot dispatch or overwrite a newer draft')
  }
  const tamperedRes = await overdriveCmd.handler({
    agent,
    rawInput: `approve ${planned.runId} sha256:tampered`,
  })
  assert.equal(tamperedRes.kind, 'error')
  assert.equal(host.getDispatchCount(), 0)
  const projAfterTamper = host.ctx.sessionProjections.stateOf(session, 'overdrive')
  assert.equal(projAfterTamper.runs[planned.runId].status, 'NEEDS_ATTENTION')
  assert.equal(projAfterTamper.runs[planned.runId].error.code, 'PLAN_HASH_MISMATCH')
  ok('tampered planHash is rejected and transitions run to NEEDS_ATTENTION with 0 dispatches')

  // 4c. Reject command -> CANCELLED, 0 dispatches
  const planned2 = await planTool.execute({ plan: planBasic }, { agent, callId: 'c2', rootCallId: 'c2' })
  assert.equal(planned2.ok, true)
  const rejRes = await overdriveCmd.handler({ agent, rawInput: `reject ${planned2.runId} not now` })
  assert.equal(rejRes.kind, 'success')
  assert.equal(host.getDispatchCount(), 0)
  assert.equal(
    host.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planned2.runId].status,
    'CANCELLED',
  )
  ok('/overdrive reject marks run CANCELLED without dispatching')

  // 4d. Approve via command -> starts job once; second approve is idempotent
  const planned3 = await planTool.execute({ plan: planBasic }, { agent, callId: 'c3', rootCallId: 'c3' })
  assert.equal(planned3.ok, true)
  const app1 = await overdriveCmd.handler({
    agent,
    rawInput: `approve ${planned3.runId} ${planned3.planHash}`,
  })
  assert.equal(app1.kind, 'success')
  const jobsBeforeDup = host.jobs.size
  const app2 = await overdriveCmd.handler({
    agent,
    rawInput: `approve ${planned3.runId} ${planned3.planHash}`,
  })
  assert.equal(app2.kind, 'success')
  assert.equal(host.jobs.size, jobsBeforeDup, 'duplicate approve MUST NOT create a second job')

  // Wait for job to settle
  const jobRec = Array.from(host.jobs.values())[host.jobs.size - 1]
  await jobRec.donePromise

  const finalState = host.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planned3.runId]
  assert.equal(finalState.status, 'COMPLETED')
  assert.equal(finalState.steps.draft.status, 'DONE')
  assert.equal(finalState.steps.summarize.status, 'DONE')
  assert.ok(finalState.delivery?.summary)
  ok('approved run executes to COMPLETED and duplicate approve is idempotent')

  // 4e. overdrive_status & overdrive_report
  const stRes = await statusTool.execute({ runId: planned3.runId }, { agent })
  assert.equal(stRes.ok, true)
  assert.equal(stRes.doneSteps, 2)
  assert.equal(stRes.totalSteps, 2)
  const repRes = await reportTool.execute({ runId: planned3.runId }, { agent })
  assert.equal(repRes.ok, true)
  assert.ok(repRes.text.includes('result for lead:summarize'))
  ok('overdrive_status and overdrive_report return accurate summaries')

  // 4f. Upgrade to extreme mode creates revision 2 & requires re-approval
  const planned4 = await planTool.execute({ plan: planBasic }, { agent, callId: 'c4', rootCallId: 'c4' })
  const upg = await overdriveCmd.handler({ agent, rawInput: `upgrade ${planned4.runId}` })
  assert.equal(upg.kind, 'success')
  const upgRun = host.ctx.sessionProjections.stateOf(session, 'overdrive').runs[planned4.runId]
  assert.equal(upgRun.mode, 'extreme')
  assert.equal(upgRun.revision, 2)
  assert.equal(upgRun.status, 'AWAITING_APPROVAL')
  assert.notEqual(upgRun.planHash, planned4.planHash)
  assert.ok(upgRun.plan.steps.some((s) => s.role.startsWith('review')))
  ok('/overdrive upgrade bumps revision, inserts review step, and requires re-approval')

  // 4g. Restart persistence simulation (replay events from scratch)
  const { session: replayed } = host.replaySession(session)
  const replayedRuns = host.ctx.sessionProjections.stateOf(replayed, 'overdrive').runs
  assert.equal(replayedRuns[planned3.runId].status, 'COMPLETED')
  assert.equal(replayedRuns[planned4.runId].revision, 2)
  ok('session replay restores all RunStates cleanly from plugin:overdrive/run records')

  // 4h. overdrive_start with approval dialog rejected -> CANCELLED
  const hostReject = createFakeHost(tmpDir, { approvalOutcome: 'rejected' })
  applyPlugin(hostReject.ctx, {})
  const { session: s2, agent: a2 } = hostReject.makeSession('sess-m1-2')
  const pRej = await hostReject.tools.get('overdrive_plan').execute({ plan: planBasic }, { agent: a2, callId: 'c5', rootCallId: 'c5' })
  const sRej = await hostReject.tools.get('overdrive_start').execute(
    { runId: pRej.runId, planHash: pRej.planHash },
    { agent: a2, callId: 'c6', rootCallId: 'c6' },
  )
  assert.equal(sRej.ok, false)
  assert.equal(sRej.status, 'CANCELLED')
  assert.equal(hostReject.getDispatchCount(), 0)
  assert.equal(hostReject.ctx.sessionProjections.stateOf(s2, 'overdrive').runs[pRej.runId].status, 'CANCELLED')
  ok('overdrive_start respects approval rejection and never dispatches')

  console.log('\nALL verify.mjs CHECKS PASSED')
} finally {
  rmSync(tmpDir, { recursive: true, force: true })
}
