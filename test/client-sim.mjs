/**
 * Client-side offline simulation tests (Section 13.3, zero browser needed).
 *
 * Covers:
 * 1. Client module registers under package id 'dsh-overdrive'
 * 2. Registers locale dictionaries (zh, en), toolviews (overdrive_plan, overdrive_start, overdrive_report),
 *    main panel ('overdrive'), and sidebar.panellist ('overdrive')
 * 3. PlanCard renders goal, leader, steps, budget, and triggers approve/reject/open callbacks
 * 4. RunCard renders progress, status, cancel button, and expandable delivery report
 * 5. CommandCenter renders empty state cleanly
 * 6. CommandCenter renders multi-run list, AgentWindow with Debug Prompt inspector,
 *    Compute Ledger (extreme extra compute), switches between two runs without leaking Agent panes,
 *    and closes cleanly on button click
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const planBasic = JSON.parse(readFileSync(new URL('./fixtures/plan-basic.json', import.meta.url), 'utf8'))
const planExtreme = JSON.parse(readFileSync(new URL('./fixtures/plan-extreme.json', import.meta.url), 'utf8'))

function ok(msg) {
  console.log(`ok - ${msg}`)
}

let loaded
globalThis.window = {
  __ModuleLoader__: {
    load(mod) {
      loaded = mod
    },
  },
  matchMedia: () => ({ matches: false }),
}

await import('../client.js')
assert.ok(loaded && loaded.id === 'dsh-overdrive', 'client module loads under dsh-overdrive')
ok('client module loads under package id dsh-overdrive')

// Minimal React stub with stateful hook array per render
function createFakeReact() {
  const states = new Map()
  let currentComponent = 'root'
  let hookIdx = 0

  return {
    setRenderKey(key) {
      currentComponent = key
      hookIdx = 0
    },
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat() }
    },
    useState(initial) {
      const slotKey = `${currentComponent}:${hookIdx++}`
      if (!states.has(slotKey)) {
        states.set(slotKey, typeof initial === 'function' ? initial() : initial)
      }
      const setState = (updater) => {
        const prev = states.get(slotKey)
        states.set(slotKey, typeof updater === 'function' ? updater(prev) : updater)
      }
      return [states.get(slotKey), setState]
    },
    useEffect(fn) {
      // No-op in synchronous tree inspection
      void fn
    },
  }
}

function renderTree(node, fakeReact, keyPrefix = 'root') {
  if (Array.isArray(node)) return node.map((c, i) => renderTree(c, fakeReact, `${keyPrefix}.${i}`))
  if (!node || typeof node !== 'object') return node
  if (typeof node.type === 'function') {
    fakeReact.setRenderKey(`${keyPrefix}:${node.type.name || 'fn'}`)
    const out = node.type(node.props)
    return renderTree(out, fakeReact, `${keyPrefix}:${node.type.name || 'fn'}`)
  }
  return {
    ...node,
    children: (node.children || []).map((c, i) => renderTree(c, fakeReact, `${keyPrefix}.${i}`)),
  }
}

function findAll(node, predicate) {
  const out = []
  const walk = (cur) => {
    if (Array.isArray(cur)) {
      cur.forEach(walk)
      return
    }
    if (!cur || typeof cur !== 'object') return
    if (predicate(cur)) out.push(cur)
    for (const child of cur.children || []) walk(child)
  }
  walk(node)
  return out
}

function collectText(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join(' ')
  if (typeof node === 'object') return (node.children || []).map(collectText).join(' ')
  return ''
}

const fakeReact = createFakeReact()
const plugin = loaded.factory((id) => {
  if (id === 'react') return fakeReact
  throw new Error(`unexpected require(${id})`)
})

assert.ok(Array.isArray(plugin.inject) && plugin.inject.includes('slots') && plugin.inject.includes('layout'))

const registeredSlots = []
const locales = []
const executedCommands = []
const selectedPanels = []
const settingsMutations = []
const settingsSnapshot = {
  status: 'ready',
  value: {
    maxRunsPerSession: 1,
    maxSteps: 12,
    maxAgents: 4,
    maxConcurrency: 2,
    defaultMaxTokens: 200000,
    defaultMaxWallClockSec: 1800,
    artifactInlineBytes: 16384,
    maxInputChars: 20000,
    retentionDays: 30,
    probes: false,
  },
  user: {},
  revision: 1,
  writable: true,
}
const settingsForm = {
  getSnapshot: () => settingsSnapshot,
  subscribe: () => () => {},
  async mutate(ops, revision) {
    settingsMutations.push({ ops, revision })
    return true
  },
}

const ctx = {
  logger: { info() {}, warn() {}, error() {} },
  effect(fn) {
    return fn()
  },
  locale: {
    register(ns, lang, dict) {
      locales.push({ ns, lang, keys: Object.keys(dict) })
      return () => {}
    },
    bind(ns) {
      return (key) => `${ns}.${key}`
    },
  },
  remote: {
    commands: {
      async execute(sessionId, line, attachments) {
        executedCommands.push({ sessionId, line, attachments })
        return { ok: true, value: { kind: 'success', text: 'ok' } }
      },
    },
  },
  layout: {
    selectPanel(id) {
      selectedPanels.push(id)
    },
  },
  configForms: {
    get(namespace) {
      assert.equal(namespace, 'dsh-overdrive')
      return settingsForm
    },
    whileServed(namespaces, register) {
      assert.ok(namespaces.includes('dsh-overdrive'))
      return register(new Set(namespaces))
    },
  },
  slots: {
    inject(_name, factory) {
      const res = factory()
      if (res && typeof res[Symbol.iterator] === 'function') {
        for (const _item of res) { /* consume generator */ }
      }
    },
    register(options, component) {
      registeredSlots.push({ options, component })
      return () => {}
    },
  },
}

plugin.apply(ctx)

assert.ok(locales.some((l) => l.ns === 'overdrive' && l.lang === 'zh'))
assert.ok(locales.some((l) => l.ns === 'overdrive' && l.lang === 'en'))

const planSlot = registeredSlots.find((s) => s.options.name === 'tool.call.toolview' && s.options.key === 'overdrive_plan')
const startSlot = registeredSlots.find((s) => s.options.name === 'tool.call.toolview' && s.options.key === 'overdrive_start')
const reportSlot = registeredSlots.find((s) => s.options.name === 'tool.call.toolview' && s.options.key === 'overdrive_report')
const mainSlot = registeredSlots.find((s) => s.options.name === 'main' && s.options.key === 'overdrive')
const sidebarSlot = registeredSlots.find((s) => s.options.name === 'sidebar.panellist' && s.options.id === 'overdrive')

const settingsSectionSlot = registeredSlots.find((s) => s.options.name === 'settings.section' && s.options.id === 'overdrive')
const rowConfigSlot = registeredSlots.find((s) => s.options.name === 'plugins.row.config' && s.options.key === 'dsh-overdrive#dsh-overdrive')

assert.ok(planSlot, 'overdrive_plan toolview registered')
assert.ok(startSlot, 'overdrive_start toolview registered')
assert.ok(reportSlot, 'overdrive_report toolview registered')
assert.ok(mainSlot, 'main CommandCenter slot registered')
assert.ok(sidebarSlot, 'sidebar.panellist entry registered')
assert.ok(settingsSectionSlot, 'settings.section entry registered')
assert.ok(rowConfigSlot, 'plugins.row.config entry registered')
ok('all client slots and locale dictionaries register cleanly')

// Test PlanCard rendering & callbacks
{
  const injected = planSlot.options.inject('sess-1')
  const tree = renderTree(
    fakeReact.createElement(planSlot.component, {
      phase: 'result',
      block: {
        meta: {
          ok: true,
          runId: 'od-ui-1',
          planHash: 'sha256:abc123',
          plan: planBasic,
          estimate: { estimatedTokenRange: '12000–60000' },
        },
      },
      useProjection: () => ({ runs: {} }),
      ...injected,
    }),
    fakeReact,
    'plancard',
  )
  const text = collectText(tree)
  assert.ok(text.includes(planBasic.goal), 'PlanCard displays plan goal')
  assert.ok(text.includes('批准上限') && text.includes('预计用量'))
  assert.ok(text.includes('未声明写入范围'))
  assert.ok(text.includes('draft'), 'PlanCard displays step ids')
  assert.ok(text.includes('summarize'), 'PlanCard displays lead step')

  const approveBtn = findAll(tree, (n) => n.type === 'button' && n.props['data-action'] === 'approve')[0]
  const rejectBtn = findAll(tree, (n) => n.type === 'button' && n.props['data-action'] === 'reject')[0]
  const openBtn = findAll(tree, (n) => n.type === 'button' && n.props['data-action'] === 'open')[0]
  assert.ok(approveBtn && !approveBtn.props.disabled)
  assert.ok(rejectBtn && !rejectBtn.props.disabled)
  assert.ok(openBtn)

  await approveBtn.props.onClick()
  assert.equal(executedCommands.at(-1).sessionId, 'sess-1')
  assert.equal(executedCommands.at(-1).line, '/overdrive approve od-ui-1 sha256:abc123')

  openBtn.props.onClick({ currentTarget: null })
  assert.equal(selectedPanels.at(-1), 'overdrive')
  ok('PlanCard renders plan details and wires approve/reject/open actions')
}

// Test RunCard rendering & delivery toggle
{
  const injected = startSlot.options.inject('sess-1')
  const runCompleted = {
    runId: 'od-ui-1',
    sessionId: 'sess-1',
    status: 'COMPLETED',
    jobId: 'overdrive-job-1',
    plan: planBasic,
    steps: {
      draft: { id: 'draft', role: 'writer', model: planBasic.steps[0].model, status: 'DONE' },
      summarize: { id: 'summarize', role: 'lead', model: planBasic.steps[1].model, status: 'DONE' },
    },
    compute: { actual: { tokensIn: 500, tokensOut: 200 } },
    delivery: { summary: 'Final summary line' },
  }
  const tree = renderTree(
    fakeReact.createElement(startSlot.component, {
      phase: 'result',
      block: { meta: { ok: true, runId: 'od-ui-1', jobId: 'overdrive-job-1', status: 'QUEUED' } },
      useProjection: () => ({ runs: { 'od-ui-1': runCompleted } }),
      ...injected,
    }),
    fakeReact,
    'runcard',
  )
  const text = collectText(tree)
  assert.ok(text.includes('COMPLETED'))
  assert.ok(text.includes('2/2'))
  const toggleBtn = findAll(tree, (n) => n.type === 'button' && n.props['data-action'] === 'toggle-report')[0]
  assert.ok(toggleBtn, 'RunCard shows View Delivery button on completion')
  toggleBtn.props.onClick()
  const treeAfter = renderTree(
    fakeReact.createElement(startSlot.component, {
      phase: 'result',
      block: { meta: { ok: true, runId: 'od-ui-1', jobId: 'overdrive-job-1', status: 'QUEUED' } },
      useProjection: () => ({ runs: { 'od-ui-1': runCompleted } }),
      ...injected,
    }),
    fakeReact,
    'runcard',
  )
  assert.ok(collectText(treeAfter).includes('Final summary line'))
  ok('RunCard shows live projection progress and toggles final delivery report')
}

// Test CommandCenter empty state
{
  const emptyTree = renderTree(
    fakeReact.createElement(mainSlot.component, {
      useSessions: (sel) => sel({ projectionsBySession: {} }),
    }),
    fakeReact,
    'cc-empty',
  )
  assert.ok(findAll(emptyTree, (n) => n.props?.['data-overdrive-empty'] === 'true').length === 1)
  ok('CommandCenter renders empty state cleanly')
  assert.ok(collectText(emptyTree).includes('复制双模型审稿示例'))
}

// Test CommandCenter multi-run isolation, AgentWindow, Compute Ledger, Close
{
  const run1 = {
    runId: 'od-run-1',
    sessionId: 'sess-1',
    updatedAt: 2000,
    status: 'COMPLETED',
    mode: 'standard',
    revision: 1,
    planHash: 'sha256:r1',
    plan: planBasic,
    steps: {
      draft: {
        id: 'draft',
        role: 'writer',
        model: planBasic.steps[0].model,
        status: 'DONE',
        attempts: 1,
        startedAt: 1000,
        settledAt: 1500,
        usage: { tokensIn: 100, tokensOut: 50 },
        outputs: [{ artifactId: 'a1', name: 'points.md', path: '.dsh-overdrive/runs/od-run-1/artifacts/draft/points.md', bytes: 20, inline: '3 points' }],
        promptPreview: 'You are writer in DSH Overdrive run od-run-1.',
      },
      summarize: {
        id: 'summarize',
        role: 'lead',
        model: planBasic.steps[1].model,
        status: 'DONE',
        attempts: 1,
        outputs: [],
      },
    },
    artifacts: { a1: { artifactId: 'a1', path: '.dsh-overdrive/runs/od-run-1/artifacts/draft/points.md', bytes: 20 } },
    compute: { intended: { steps: 2, reviews: 0, maxTokens: 60000, maxWallClockSec: 900 }, actual: { dispatches: 2, reviews: 0, tokensIn: 100, tokensOut: 50, wallClockMs: 500 } },
    logs: [{ at: 1000, message: 'started' }],
  }
  const run2 = {
    runId: 'od-run-2',
    sessionId: 'sess-2',
    updatedAt: 1000,
    status: 'RUNNING',
    mode: 'extreme',
    revision: 1,
    planHash: 'sha256:r2',
    plan: planExtreme,
    steps: {
      analyze: { id: 'analyze', role: 'analyst', model: planExtreme.steps[0].model, status: 'DONE', outputs: [] },
      'review-sec': { id: 'review-sec', role: 'reviewer', model: planExtreme.steps[1].model, status: 'DISPATCHED', outputs: [] },
      'release-notes': { id: 'release-notes', role: 'lead', model: planExtreme.steps[2].model, status: 'PENDING', outputs: [] },
    },
    artifacts: {},
    compute: { intended: { steps: 3, reviews: 1, maxTokens: 150000, maxWallClockSec: 1800 }, actual: { dispatches: 2, reviews: 1, tokensIn: 400, tokensOut: 200, wallClockMs: 900 } },
    logs: [],
  }

  const sessionsState = {
    projectionsBySession: {
      'sess-1': { values: { overdrive: { runs: { 'od-run-1': run1 } } } },
      'sess-2': { values: { overdrive: { runs: { 'od-run-2': run2 } } } },
    },
  }

  // First render selects run1 (or requested run, let's click run1 explicitly)
  let ccTree = renderTree(
    fakeReact.createElement(mainSlot.component, {
      useSessions: (sel) => sel(sessionsState),
    }),
    fakeReact,
    'cc-multi',
  )
  const run1Btn = findAll(ccTree, (n) => n.props?.['data-run-item'] === 'od-run-1')[0]
  const run2Btn = findAll(ccTree, (n) => n.props?.['data-run-item'] === 'od-run-2')[0]
  assert.ok(run1Btn && run2Btn, 'both runs appear in CommandCenter list')

  run1Btn.props.onClick()
  ccTree = renderTree(
    fakeReact.createElement(mainSlot.component, {
      useSessions: (sel) => sel(sessionsState),
    }),
    fakeReact,
    'cc-multi',
  )
  assert.ok(findAll(ccTree, (n) => n.props?.['data-agent-window'] === 'od-run-1:draft').length === 1)
  const handoff = findAll(ccTree, n => n.type === 'button' && collectText(n).includes('上游已完成'))[0]
  assert.ok(handoff && collectText(handoff).includes('points.md'))
  handoff.props.onClick()
  const afterHandoff = renderTree(fakeReact.createElement(mainSlot.component, {
    useSessions: sel => sel(sessionsState),
  }), fakeReact, 'cc-multi')
  assert.equal(findAll(afterHandoff, n => n.props?.['data-agent-window'] === 'od-run-1:summarize').length, 1)

  // Switch to run2 -> AgentWindow must show run2's step, NOT run1's step
  run2Btn.props.onClick()
  ccTree = renderTree(
    fakeReact.createElement(mainSlot.component, {
      useSessions: (sel) => sel(sessionsState),
    }),
    fakeReact,
    'cc-multi',
  )
  assert.ok(findAll(ccTree, (n) => n.props?.['data-agent-window'] === 'od-run-2:analyze').length === 1)
  assert.ok(collectText(ccTree).includes('overdrive.extraCompute'), 'extreme mode highlights extra compute in ledger')

  const renderCenter = () => renderTree(fakeReact.createElement(mainSlot.component, {
    useSessions: sel => sel(sessionsState),
  }), fakeReact, 'cc-multi')
  const member = findAll(ccTree, n => n.props?.className === 'od-member' && n.props?.title)[0]
  member.props.onClick()
  const drawer = findAll(renderCenter(), n => n.type === 'dialog')[0]
  assert.ok(drawer, 'selecting a roster member opens the step inspector')
  drawer.props.onClose()
  const theme = findAll(ccTree, n => n.type === 'button' && collectText(n) === '切换深色')[0]
  theme.props.onClick()
  assert.equal(renderCenter().props['data-film'], 'dark')
  const stage = findAll(ccTree, n => n.props?.['data-stage'])[0]
  assert.equal(stage.props['data-stage'], run2.status)
  assert.equal(findAll(stage, n => n.props?.['data-action'] === 'cc-approve').length, 0)
  // Close panel button calls layout.selectPanel(null)
  const closeBtn = findAll(ccTree, (n) => n.type === 'button' && n.props['data-action'] === 'cc-close')[0]
  closeBtn.props.onClick()
  assert.equal(selectedPanels.at(-1), null)
  ok('CommandCenter isolates AgentWindows across runs, renders extreme ledger, and closes cleanly')
}

// Legacy runs (probe records without plan.steps) must not crash the dossier stage
{
  const legacyRun = {
    runId: 'od-legacy',
    sessionId: 'sess-legacy',
    updatedAt: 1,
    status: 'AWAITING_APPROVAL',
    mode: 'standard',
    revision: 1,
    planHash: 'sha256:legacy',
    plan: { goal: 'legacy probe plan' },
    steps: {},
    logs: [],
  }
  const legacyState = {
    projectionsBySession: {
      'sess-legacy': { values: { overdrive: { runs: { 'od-legacy': legacyRun } } } },
    },
  }
  const legacyTree = renderTree(
    fakeReact.createElement(mainSlot.component, {
      useSessions: (sel) => sel(legacyState),
    }),
    fakeReact,
    'cc-legacy',
  )
  assert.ok(collectText(legacyTree).includes('legacy probe plan'))
  assert.equal(findAll(legacyTree, (n) => n.props?.['data-stage'])[0].props['data-stage'], 'AWAITING_APPROVAL')
  ok('CommandCenter tolerates legacy runs without plan.steps')
}

// Settings section and Plugins row config
{
  const renderSection = () =>
    renderTree(
      fakeReact.createElement(settingsSectionSlot.component, { close: () => {} }),
      fakeReact,
      'settings',
    )

  let tree = renderSection()
  assert.ok(
    findAll(tree, (n) => n.props?.['data-setting'] === 'maxSteps').length === 1,
    'settings section renders maxSteps field',
  )
  assert.ok(
    findAll(tree, (n) => n.props?.['data-setting'] === 'retentionDays').length === 1,
    'settings section renders reserved retentionDays field',
  )

  const maxStepsDiv = findAll(tree, (n) => n.props?.['data-setting'] === 'maxSteps')[0]
  const input = maxStepsDiv.children.find((c) => c.type === 'input')
  assert.ok(input, 'maxSteps number input rendered')
  input.props.onChange({ target: { value: '20' } })

  tree = renderSection()
  const saveBtn = findAll(
    tree,
    (n) => n.type === 'button' && collectText(n).includes('overdrive.settingsSave'),
  )[0]
  assert.ok(saveBtn, 'settings save button rendered')
  await saveBtn.props.onClick()

  const last = settingsMutations.at(-1)
  assert.ok(last && last.revision === 1, 'save carries the read revision')
  assert.ok(
    last.ops.some((op) => op.op === 'set' && op.path[0] === 'maxSteps' && op.value === 20),
    'save writes the changed maxSteps value',
  )
  ok('settings.section renders all fields and saves a changed value')
}

{
  const rowTree = renderTree(
    fakeReact.createElement(rowConfigSlot.component, {
      view: 'page',
      form: { state: settingsSnapshot, mutate: settingsForm.mutate },
    }),
    fakeReact,
    'rowsettings',
  )
  assert.ok(
    findAll(rowTree, (n) => n.props?.['data-setting'] === 'maxAgents').length === 1,
    'row config renders the shared form',
  )
  const summaryTree = renderTree(
    fakeReact.createElement(rowConfigSlot.component, { view: 'summary' }),
    fakeReact,
    'rowsettings-summary',
  )
  assert.ok(collectText(summaryTree).includes('overdrive.settingsDesc'), 'row summary renders description')
  ok('plugins.row.config renders the same form and a summary view')
}

console.log('\nALL client-sim.mjs CHECKS PASSED')
