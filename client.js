/**
 * DSH Overdrive — Web/Desktop Client Plugin (v0.5.0).
 *
 * UI Surfaces (pure projection readers, zero direct Host file access):
 * 1. `tool.call.toolview` (key: 'overdrive_plan')   — PlanCard with Approve / Reject / Open Command Center
 * 2. `tool.call.toolview` (key: 'overdrive_start')  — RunCard with live progress, steps, delivery toggle
 * 3. `tool.call.toolview` (key: 'overdrive_report') — ReportCard with final delivery summary
 * 4. `main` (key: 'overdrive') + `sidebar.panellist` (id: 'overdrive') — Command Center with:
 *    - Left: cross-session Run list
 *    - Top: status, budget, approve / upgrade / cancel / close
 *    - Center: DAG step tree & attention controls (retry / cancel)
 *    - Right: in-app AgentWindow pane (DECISIONS.md #1, per-run isolated, optional Debug Prompt view)
 *    - Bottom: Compute Ledger (intended vs actual, extreme reviews), Artifacts, Logs
 *    - Intro CSS transition (700ms, skippable, respects prefers-reduced-motion)
 *    - Keyboard accessibility (Tab order, Escape closes panel & restores focus)
 * 5. `settings.section` (id: 'overdrive') + `plugins.row.config` (key: 'dsh-overdrive#dsh-overdrive')
 *    — shared settings form over the Host's volatile Config; saves affect new plans only.
 *
 * Styling uses only DSH CSS variables (--dsw-alias-*, --dsw-radius-*, --dsw-font-*).
 */

window.__ModuleLoader__.load({
  id: 'dsh-overdrive',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const useState = React.useState
    const useEffect = React.useEffect || (() => {})

    const NS = 'overdrive'
    const PANEL_ID = 'overdrive'

    const ZH = {
      panel: 'Overdrive',
      title: 'Overdrive 指挥中心',
      approve: '批准并启动',
      reject: '拒绝',
      cancel: '取消任务',
      retry: '重试步骤',
      upgrade: '升级极致模式',
      close: '关闭面板',
      openCenter: '打开 Command Center',
      viewReport: '查看交付结果',
      hideReport: '收起交付结果',
      submitted: '已提交',
      emptyRuns: '暂无 Overdrive 任务。在对话中让助手调用 overdrive_plan 即可生成计划卡。',
      computeLedger: '计算账本',
      agentPane: 'Agent 面板',
      artifacts: '产物列表',
      logs: '运行日志',
      skipTransition: '跳过过场',
      debugPrompt: '查看派发 Prompt（隔离验证）',
      hidePrompt: '隐藏 Prompt',
      extraCompute: '额外计算（极致评审）',
      settingsSection: 'Overdrive 设置',
      settingsDesc: '调整 Overdrive 的运行上限。保存后只影响新计划；运行中的任务按已批准计划继续。',
      settingsGroupRun: '运行',
      settingsGroupAdvanced: '高级',
      settingsGroupDeveloper: '开发者',
      settingsSave: '保存',
      settingsSaving: '保存中…',
      settingsSaved: '已保存',
      settingsSaveFailed: '保存失败：配置可能已被其他窗口修改，请重试。',
      settingsReadOnly: '当前部署的配置为只读。',
      settingsUnavailable: 'Overdrive 配置尚未加载。',
      settingsLoading: '正在加载配置…',
      settingsOverridden: '已覆盖',
      settingsResetAll: '全部恢复默认',
      settingsReserved: '预留，暂未生效',
      settingsReservedHelp: '此项已预留，当前版本不会生效。',
      settingsRestartHint: '需重启插件生效',
      settingsBooleanHelp: '启用',
      settingsFieldInvalid: '请输入范围内的整数',
      f_maxRunsPerSession: '每会话并发任务上限',
      f_maxSteps: '计划最大步骤数',
      f_maxAgents: '最大 Agent 数',
      f_maxConcurrency: '最大并发步骤数',
      f_defaultMaxTokens: '单任务默认 Token 上限',
      f_defaultMaxWallClockSec: '单任务默认超时（秒）',
      f_artifactInlineBytes: '内联产物上限（字节）',
      f_maxInputChars: '单步输入字符上限',
      f_retentionDays: '产物保留天数',
      f_probes: '启用 M0 探针',
      fh_maxRunsPerSession: '同一会话可同时运行的 Overdrive 任务数。',
      fh_maxSteps: '单个计划允许的最大步骤数。',
      fh_maxAgents: '计划中允许的最大不同角色/Agent 数。',
      fh_maxConcurrency: '同时派发的步骤上限；写步骤仍会串行。',
      fh_defaultMaxTokens: '新计划默认的 token 预算上限。',
      fh_defaultMaxWallClockSec: '新计划默认的墙钟超时（秒）。',
      fh_artifactInlineBytes: '小于该值的文本产物会内联到 RunState；更大的只落文件。',
      fh_maxInputChars: '单个输入文本注入提示词时的截断上限。',
      fh_retentionDays: '预留：自动清理运行产物的天数，当前版本暂未执行清理。',
      fh_probes: 'M0 探针工具；切换后需重启插件生效。',
    }

    const EN = {
      panel: 'Overdrive',
      title: 'Overdrive Command Center',
      approve: 'Approve & Start',
      reject: 'Reject',
      cancel: 'Cancel Run',
      retry: 'Retry Step',
      upgrade: 'Upgrade Extreme',
      close: 'Close',
      openCenter: 'Open Command Center',
      viewReport: 'View Delivery',
      hideReport: 'Hide Delivery',
      submitted: 'Submitted',
      emptyRuns: 'No Overdrive runs yet. Ask the assistant to call overdrive_plan in a conversation.',
      computeLedger: 'Compute Ledger',
      agentPane: 'Agent Window',
      artifacts: 'Artifacts',
      logs: 'Run Logs',
      skipTransition: 'Skip Intro',
      debugPrompt: 'Inspect Dispatched Prompt',
      hidePrompt: 'Hide Prompt',
      extraCompute: 'Extra Compute (Extreme Reviews)',
      settingsSection: 'Overdrive Settings',
      settingsDesc: 'Adjust Overdrive run limits. Saved values apply to new plans only; running tasks keep their approved plan.',
      settingsGroupRun: 'Run',
      settingsGroupAdvanced: 'Advanced',
      settingsGroupDeveloper: 'Developer',
      settingsSave: 'Save',
      settingsSaving: 'Saving…',
      settingsSaved: 'Saved',
      settingsSaveFailed: 'Save failed: the configuration may have changed elsewhere. Try again.',
      settingsReadOnly: 'This deployment stores settings read-only.',
      settingsUnavailable: 'Overdrive settings are not loaded yet.',
      settingsLoading: 'Loading settings…',
      settingsOverridden: 'Overridden',
      settingsResetAll: 'Reset all',
      settingsReserved: 'Reserved, not active yet',
      settingsReservedHelp: 'Reserved for a future version; changing it has no effect today.',
      settingsRestartHint: 'Requires plugin reload',
      settingsBooleanHelp: 'Enabled',
      settingsFieldInvalid: 'Enter an integer within the allowed range',
      f_maxRunsPerSession: 'Concurrent runs per session',
      f_maxSteps: 'Max steps per plan',
      f_maxAgents: 'Max agents',
      f_maxConcurrency: 'Max concurrent steps',
      f_defaultMaxTokens: 'Default token budget per run',
      f_defaultMaxWallClockSec: 'Default wall-clock timeout (s)',
      f_artifactInlineBytes: 'Inline artifact limit (bytes)',
      f_maxInputChars: 'Max input chars per step',
      f_retentionDays: 'Artifact retention (days)',
      f_probes: 'Enable M0 probes',
      fh_maxRunsPerSession: 'How many Overdrive runs may be active in one session.',
      fh_maxSteps: 'Maximum number of steps in a plan.',
      fh_maxAgents: 'Maximum distinct roles/agents in a plan.',
      fh_maxConcurrency: 'Maximum concurrently dispatched steps; writer steps still run serially.',
      fh_defaultMaxTokens: 'Default token budget for a new plan.',
      fh_defaultMaxWallClockSec: 'Default wall-clock timeout for a new plan.',
      fh_artifactInlineBytes: 'Text artifacts smaller than this are inlined into RunState; larger ones stay on disk.',
      fh_maxInputChars: 'Truncation limit for one input text injected into a step prompt.',
      fh_retentionDays: 'Reserved: days before run artifacts are cleaned up; cleanup is not implemented yet.',
      fh_probes: 'M0 probe tools; changes take effect after a plugin reload.',
    }

    // -----------------------------------------------------------------------
    // Tiny client-local selection store (does not duplicate Host RunState)
    // -----------------------------------------------------------------------
    function createSimpleStore(initial) {
      let current = initial
      const listeners = new Set()
      return {
        get: () => current,
        set(next) {
          current = next
          for (const fn of listeners) {
            try { fn(current) } catch { /* ignore */ }
          }
        },
        subscribe(fn) {
          listeners.add(fn)
          return () => listeners.delete(fn)
        },
      }
    }

    const selectedRunStore = createSimpleStore(null)
    const seenIntroRuns = new Set()
    let lastTriggerElement = null

    function useStoreValue(store) {
      if (typeof React.useSyncExternalStore === 'function') {
        return React.useSyncExternalStore(store.subscribe, store.get, store.get)
      }
      const [, setTick] = useState(0)
      useEffect(() => store.subscribe(() => setTick((n) => n + 1)), [])
      return store.get()
    }

    // -----------------------------------------------------------------------
    // Helpers: theme tokens, topological depth, formatting, projection lookup
    // -----------------------------------------------------------------------
    function ensureStyles() {
      if (typeof document === 'undefined' || document.getElementById('dsh-overdrive-style')) return
      const style = document.createElement('style')
      style.id = 'dsh-overdrive-style'
      style.textContent = [
        '@keyframes odFadeSlide { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }',
        '.od-intro-anim { animation: odFadeSlide 700ms ease-out; }',
        '@media (prefers-reduced-motion: reduce) { .od-intro-anim { animation: none !important; } }',
      ].join('\n')
      document.head?.appendChild?.(style)
    }

    function prefersReducedMotion() {
      try {
        return Boolean(globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches)
      } catch {
        return false
      }
    }

    const TOKENS = {
      bg: 'var(--dsw-alias-bg-base, #111318)',
      surface: 'var(--dsw-alias-bg-surface, #191d24)',
      surfaceAlt: 'var(--dsw-alias-bg-subtle, rgba(127,127,127,0.08))',
      border: 'var(--dsw-alias-border-default, rgba(127,127,127,0.25))',
      text: 'var(--dsw-alias-text-primary, inherit)',
      muted: 'var(--dsw-alias-text-secondary, rgba(127,127,127,0.85))',
      accent: 'var(--dsw-alias-brand-primary, #3b82f6)',
      success: 'var(--dsw-alias-status-success, #22c55e)',
      warning: 'var(--dsw-alias-status-warning, #f59e0b)',
      danger: 'var(--dsw-alias-status-danger, #ef4444)',
      radiusSm: 'var(--dsw-radius-sm, 6px)',
      radiusMd: 'var(--dsw-radius-md, 10px)',
      fontSans: 'var(--dsw-font-sans, inherit)',
      fontMono: 'var(--dsw-font-mono, monospace)',
    }

    function statusColor(status) {
      switch (status) {
        case 'COMPLETED':
        case 'DONE':
        case 'REVIEWED':
          return TOKENS.success
        case 'RUNNING':
        case 'REVIEWING':
        case 'INTEGRATING':
        case 'DISPATCHED':
        case 'QUEUED':
        case 'READY':
          return TOKENS.accent
        case 'AWAITING_APPROVAL':
        case 'NEEDS_ATTENTION':
        case 'PAUSED':
          return TOKENS.warning
        case 'FAILED':
        case 'CANCELLED':
          return TOKENS.danger
        default:
          return TOKENS.muted
      }
    }

    function badgeStyle(color) {
      return {
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: TOKENS.radiusSm,
        border: `1px solid ${color}`,
        color,
        fontSize: 11,
        fontWeight: 600,
        fontFamily: TOKENS.fontMono,
        lineHeight: 1.4,
      }
    }

    function btnStyle(variant = 'default', disabled = false) {
      const base = {
        padding: '5px 12px',
        borderRadius: TOKENS.radiusSm,
        fontSize: 12,
        fontWeight: 500,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        border: `1px solid ${TOKENS.border}`,
        background: TOKENS.surfaceAlt,
        color: TOKENS.text,
        fontFamily: TOKENS.fontSans,
      }
      if (variant === 'primary') {
        base.background = TOKENS.accent
        base.border = `1px solid ${TOKENS.accent}`
        base.color = '#ffffff'
      } else if (variant === 'danger') {
        base.border = `1px solid ${TOKENS.danger}`
        base.color = TOKENS.danger
      }
      return base
    }

    function computeStepDepths(steps) {
      const byId = new Map((steps || []).map((s) => [s.id, s]))
      const memo = new Map()
      const depthOf = (id, stack = new Set()) => {
        if (memo.has(id)) return memo.get(id)
        if (stack.has(id)) return 0
        stack.add(id)
        const s = byId.get(id)
        if (!s || !Array.isArray(s.dependsOn) || s.dependsOn.length === 0) {
          memo.set(id, 0)
          return 0
        }
        let maxD = 0
        for (const dep of s.dependsOn) {
          maxD = Math.max(maxD, depthOf(dep, stack) + 1)
        }
        memo.set(id, maxD)
        return maxD
      }
      for (const s of steps || []) depthOf(s.id)
      return memo
    }

    function formatMs(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-'
      if (ms < 1000) return `${Math.round(ms)}ms`
      if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
      return `${(ms / 60000).toFixed(1)}m`
    }

    function formatTime(ts) {
      if (!ts) return '-'
      try {
        return new Date(ts).toLocaleTimeString()
      } catch {
        return String(ts)
      }
    }

    function collectRunsFromSessionsSnapshot(sessionsState) {
      const list = []
      const seen = new Set()
      if (!sessionsState || typeof sessionsState !== 'object') return list

      const projBySession = sessionsState.projectionsBySession || {}
      for (const [sid, snap] of Object.entries(projBySession)) {
        const val = snap?.values?.overdrive ?? snap?.overdrive
        if (val?.runs && typeof val.runs === 'object') {
          for (const run of Object.values(val.runs)) {
            if (run?.runId && !seen.has(run.runId)) {
              seen.add(run.runId)
              list.push({ ...run, sessionId: run.sessionId || sid })
            }
          }
        }
      }

      const byId = sessionsState.byId || {}
      for (const [sid, summary] of Object.entries(byId)) {
        const val = summary?.projectionValues?.overdrive
        if (val?.runs && typeof val.runs === 'object') {
          for (const run of Object.values(val.runs)) {
            if (run?.runId && !seen.has(run.runId)) {
              seen.add(run.runId)
              list.push({ ...run, sessionId: run.sessionId || sid })
            }
          }
        }
      }

      list.sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
      return list
    }

    // -----------------------------------------------------------------------
    // 1. PlanCard (tool.call.toolview -> overdrive_plan)
    // -----------------------------------------------------------------------
    function makePlanCard(t) {
      return function PlanCard(props) {
        const { phase, block, useProjection, approve, reject, open } = props
        const [actionState, setActionState] = useState(null) // 'submitting' | 'submitted' | 'error'
        const [feedback, setFeedback] = useState('')

        const meta = phase === 'result' ? (block?.meta || {}) : (block?.args || {})
        const plan = meta?.plan || (meta?.goal ? meta : null)
        const runId = meta?.runId || ''
        const planHash = meta?.planHash || ''
        const proj = typeof useProjection === 'function' ? useProjection('overdrive') : null
        const liveRun = runId && proj?.runs ? proj.runs[runId] : null
        const status = liveRun?.status || (meta?.ok === false ? 'INVALID' : 'AWAITING_APPROVAL')

        if (meta?.ok === false && Array.isArray(meta.errors)) {
          return h(
            'div',
            {
              style: {
                border: `1px solid ${TOKENS.danger}`,
                borderRadius: TOKENS.radiusMd,
                padding: 12,
                background: TOKENS.surfaceAlt,
                fontFamily: TOKENS.fontSans,
              },
            },
            h('div', { style: { fontWeight: 600, color: TOKENS.danger, marginBottom: 6 } }, 'Overdrive 计划校验未通过'),
            h(
              'ul',
              { style: { margin: 0, paddingLeft: 18, fontSize: 12 } },
              meta.errors.map((err, i) => h('li', { key: i }, err)),
            ),
          )
        }

        if (!plan) {
          return h(
            'div',
            { style: { padding: 10, fontSize: 12, color: TOKENS.muted } },
            phase === 'preparing' ? '正在生成 Overdrive 执行计划…' : '等待 Overdrive 计划结果…',
          )
        }

        const steps = Array.isArray(plan.steps) ? plan.steps : []
        const depths = computeStepDepths(steps)
        const canAct = Boolean(runId && planHash) && status === 'AWAITING_APPROVAL' && actionState !== 'submitting' && actionState !== 'submitted'
        const estimate = meta?.estimate || {}

        const onApprove = async () => {
          if (!canAct || !approve) return
          setActionState('submitting')
          try {
            await approve(runId, planHash)
            setActionState('submitted')
            setFeedback(t('submitted'))
          } catch (err) {
            setActionState('error')
            setFeedback(String(err?.message || err))
          }
        }

        const onReject = async () => {
          if (!canAct || !reject) return
          setActionState('submitting')
          try {
            await reject(runId)
            setActionState('submitted')
            setFeedback('已拒绝')
          } catch (err) {
            setActionState('error')
            setFeedback(String(err?.message || err))
          }
        }

        const onOpen = (ev) => {
          lastTriggerElement = ev?.currentTarget || null
          open?.(runId)
        }

        return h(
          'div',
          {
            'data-overdrive-card': 'plan',
            style: {
              border: `1px solid ${TOKENS.border}`,
              borderRadius: TOKENS.radiusMd,
              padding: 14,
              background: TOKENS.surfaceAlt,
              fontFamily: TOKENS.fontSans,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            },
          },
          // Header
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h(
              'div',
              { style: { fontWeight: 700, fontSize: 14 } },
              `Overdrive 计划：${plan.goal || ''}`,
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('span', { style: badgeStyle(plan.compute?.mode === 'extreme' ? TOKENS.warning : TOKENS.accent) }, plan.compute?.mode || 'standard'),
              h('span', { style: badgeStyle(statusColor(status)) }, status),
            ),
          ),
          // Meta line: leader, agents, concurrency, token estimate
          h(
            'div',
            { style: { fontSize: 12, color: TOKENS.muted, display: 'flex', gap: 12, flexWrap: 'wrap' } },
            h('span', null, `主管: ${plan.leader?.provider || ''}/${plan.leader?.model || ''}`),
            h('span', null, `人数上限: ${plan.compute?.maxAgents ?? '-'}`),
            h('span', null, `并发上限: ${plan.compute?.maxConcurrency ?? '-'}`),
            h('span', null, `Token 预算: ${estimate.estimatedTokenRange || plan.compute?.maxTokens || '-'}`),
            h('span', null, `超时: ${plan.compute?.maxWallClockSec ?? '-'}s`),
          ),
          // Step tree
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            steps.map((s) => {
              const depth = depths.get(s.id) || 0
              const liveStep = liveRun?.steps?.[s.id]
              const stepStatus = liveStep?.status || 'PENDING'
              return h(
                'div',
                {
                  key: s.id,
                  style: {
                    marginLeft: depth * 18,
                    padding: '6px 10px',
                    borderRadius: TOKENS.radiusSm,
                    border: `1px solid ${TOKENS.border}`,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 12,
                  },
                },
                h(
                  'div',
                  null,
                  h('strong', null, `${s.id}`),
                  ` · ${s.title} `,
                  h('span', { style: { color: TOKENS.muted } }, `[${s.role}] (${s.model?.provider}/${s.model?.model})`),
                ),
                h('span', { style: badgeStyle(statusColor(stepStatus)) }, stepStatus),
              )
            }),
          ),
          // Completion criteria
          h(
            'div',
            { style: { fontSize: 12, color: TOKENS.muted } },
            `完成条件：${plan.completion?.criteria || '-'}`,
          ),
          // Actions
          h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
            h(
              'button',
              {
                type: 'button',
                'data-action': 'approve',
                disabled: !canAct,
                onClick: onApprove,
                style: btnStyle('primary', !canAct),
              },
              actionState === 'submitted' || status !== 'AWAITING_APPROVAL' ? t('submitted') : t('approve'),
            ),
            h(
              'button',
              {
                type: 'button',
                'data-action': 'reject',
                disabled: !canAct,
                onClick: onReject,
                style: btnStyle('danger', !canAct),
              },
              t('reject'),
            ),
            h(
              'button',
              {
                type: 'button',
                'data-action': 'open',
                onClick: onOpen,
                style: btnStyle('default', false),
              },
              t('openCenter'),
            ),
            feedback ? h('span', { style: { fontSize: 12, color: TOKENS.muted } }, feedback) : null,
          ),
        )
      }
    }

    // -----------------------------------------------------------------------
    // 2. RunCard (tool.call.toolview -> overdrive_start)
    // -----------------------------------------------------------------------
    function makeRunCard(t) {
      return function RunCard(props) {
        const { phase, block, useProjection, cancel, open } = props
        const [showReport, setShowReport] = useState(false)
        const meta = phase === 'result' ? (block?.meta || {}) : (block?.args || {})
        const runId = meta?.runId || ''
        const proj = typeof useProjection === 'function' ? useProjection('overdrive') : null
        const run = runId && proj?.runs ? proj.runs[runId] : null

        const steps = run ? Object.values(run.steps || {}) : []
        const doneCount = steps.filter((s) => s.status === 'DONE').length
        const totalCount = steps.length || 1
        const pct = Math.round((doneCount / totalCount) * 100)
        const status = run?.status || meta?.status || 'QUEUED'
        const isActive = ['QUEUED', 'RUNNING', 'REVIEWING', 'INTEGRATING'].includes(status)

        return h(
          'div',
          {
            'data-overdrive-card': 'run',
            style: {
              border: `1px solid ${TOKENS.border}`,
              borderRadius: TOKENS.radiusMd,
              padding: 12,
              background: TOKENS.surfaceAlt,
              fontFamily: TOKENS.fontSans,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            },
          },
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
            h('strong', { style: { fontSize: 13 } }, `Overdrive 运行：${run?.plan?.goal || runId}`),
            h('span', { style: badgeStyle(statusColor(status)) }, status),
          ),
          // Progress bar
          h(
            'div',
            { style: { height: 6, borderRadius: 4, background: TOKENS.border, overflow: 'hidden' } },
            h('div', { style: { width: `${pct}%`, height: '100%', background: statusColor(status), transition: 'width 200ms ease' } }),
          ),
          h(
            'div',
            { style: { fontSize: 12, color: TOKENS.muted } },
            `进度: ${doneCount}/${steps.length} · Job: ${run?.jobId || meta?.jobId || '-'} · Tokens: ${(run?.compute?.actual?.tokensIn || 0) + (run?.compute?.actual?.tokensOut || 0)}`,
          ),
          run?.error
            ? h('div', { style: { fontSize: 12, color: TOKENS.danger } }, `${run.error.code}: ${run.error.message}`)
            : null,
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            steps.map((s) =>
              h(
                'div',
                { key: s.id, style: { display: 'flex', justifyContent: 'space-between', fontSize: 12 } },
                h('span', null, `${s.id} (${s.role}) · ${s.model?.provider}/${s.model?.model}`),
                h('span', { style: badgeStyle(statusColor(s.status)) }, s.status),
              ),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h(
              'button',
              {
                type: 'button',
                'data-action': 'open',
                onClick: (ev) => {
                  lastTriggerElement = ev?.currentTarget || null
                  open?.(runId)
                },
                style: btnStyle('default', false),
              },
              t('openCenter'),
            ),
            isActive
              ? h(
                  'button',
                  {
                    type: 'button',
                    'data-action': 'cancel',
                    onClick: () => cancel?.(runId),
                    style: btnStyle('danger', false),
                  },
                  t('cancel'),
                )
              : null,
            run?.delivery?.summary
              ? h(
                  'button',
                  {
                    type: 'button',
                    'data-action': 'toggle-report',
                    onClick: () => setShowReport(!showReport),
                    style: btnStyle('primary', false),
                  },
                  showReport ? t('hideReport') : t('viewReport'),
                )
              : null,
          ),
          showReport && run?.delivery?.summary
            ? h(
                'pre',
                {
                  style: {
                    margin: 0,
                    padding: 10,
                    borderRadius: TOKENS.radiusSm,
                    border: `1px solid ${TOKENS.border}`,
                    whiteSpace: 'pre-wrap',
                    fontSize: 12,
                    fontFamily: TOKENS.fontMono,
                  },
                },
                run.delivery.summary,
              )
            : null,
        )
      }
    }

    // -----------------------------------------------------------------------
    // 3. ReportCard (tool.call.toolview -> overdrive_report)
    // -----------------------------------------------------------------------
    function makeReportCard(t) {
      return function ReportCard(props) {
        const { phase, block, open } = props
        const meta = phase === 'result' ? (block?.meta || {}) : {}
        const runId = meta?.runId || ''
        return h(
          'div',
          {
            'data-overdrive-card': 'report',
            style: {
              border: `1px solid ${TOKENS.success}`,
              borderRadius: TOKENS.radiusMd,
              padding: 12,
              background: TOKENS.surfaceAlt,
              fontFamily: TOKENS.fontSans,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            },
          },
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
            h('strong', { style: { fontSize: 13 } }, `Overdrive 最终交付${runId ? ` (${runId})` : ''}`),
            meta?.status ? h('span', { style: badgeStyle(statusColor(meta.status)) }, meta.status) : null,
          ),
          h(
            'div',
            { style: { whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.5 } },
            meta?.text || '正在加载交付报告…',
          ),
          runId
            ? h(
                'div',
                null,
                h(
                  'button',
                  {
                    type: 'button',
                    onClick: (ev) => {
                      lastTriggerElement = ev?.currentTarget || null
                      open?.(runId)
                    },
                    style: btnStyle('default', false),
                  },
                  t('openCenter'),
                ),
              )
            : null,
        )
      }
    }

    // -----------------------------------------------------------------------
    // 4. AgentWindow (In-App Pane inside Command Center, DECISIONS.md #1)
    // -----------------------------------------------------------------------
    function AgentWindow({ run, stepDef, stepState, onRetry, onCancel, t }) {
      const [showPrompt, setShowPrompt] = useState(false)

      if (!stepDef || !stepState) {
        return h(
          'div',
          { style: { padding: 14, color: TOKENS.muted, fontSize: 12 } },
          '在中间步骤树中选择一个步骤以打开对应的 Agent 面板。',
        )
      }

      const elapsed = stepState.startedAt && stepState.settledAt
        ? formatMs(stepState.settledAt - stepState.startedAt)
        : '-'
      const tokensIn = stepState.usage?.tokensIn || 0
      const tokensOut = stepState.usage?.tokensOut || 0

      return h(
        'section',
        {
          'aria-label': `${t('agentPane')}: ${stepDef.role} (${stepDef.id})`,
          'data-agent-window': `${run.runId}:${stepDef.id}`,
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            padding: 14,
            border: `1px solid ${TOKENS.border}`,
            borderRadius: TOKENS.radiusMd,
            background: TOKENS.surfaceAlt,
            overflow: 'auto',
            minHeight: 0,
          },
        },
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 } },
          h(
            'div',
            null,
            h('div', { style: { fontWeight: 700, fontSize: 14 } }, `${stepDef.role} · ${stepDef.title}`),
            h(
              'div',
              { style: { fontSize: 11, color: TOKENS.muted, fontFamily: TOKENS.fontMono } },
              `step=${stepDef.id} · model=${stepState.model?.provider || stepDef.model?.provider}/${stepState.model?.model || stepDef.model?.model}`,
            ),
          ),
          h('span', { style: badgeStyle(statusColor(stepState.status)) }, stepState.status),
        ),
        // Timing & Tokens
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6, fontSize: 12 } },
          h('div', null, `开始: ${formatTime(stepState.startedAt)}`),
          h('div', null, `结束: ${formatTime(stepState.settledAt)}`),
          h('div', null, `耗时: ${elapsed}`),
          h('div', null, `Token: in ${tokensIn} / out ${tokensOut}`),
          h('div', null, `尝试次数: ${stepState.attempts || 0}`),
          h('div', null, `写范围: ${(stepDef.writeScope || []).join(', ') || '只读'}`),
        ),
        // Task instruction
        h(
          'div',
          { style: { fontSize: 12 } },
          h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '步骤任务'),
          h('div', { style: { color: TOKENS.muted, whiteSpace: 'pre-wrap' } }, stepDef.instruction),
        ),
        // Error / Attention controls
        stepState.error
          ? h(
              'div',
              {
                style: {
                  padding: 8,
                  borderRadius: TOKENS.radiusSm,
                  border: `1px solid ${TOKENS.danger}`,
                  fontSize: 12,
                  color: TOKENS.danger,
                },
              },
              `${stepState.error.code || 'ERROR'}: ${stepState.error.message || ''}`,
            )
          : null,
        (stepState.status === 'NEEDS_ATTENTION' || stepState.status === 'FAILED')
          ? h(
              'div',
              { style: { display: 'flex', gap: 8 } },
              h(
                'button',
                {
                  type: 'button',
                  'data-action': 'retry-step',
                  onClick: () => onRetry?.(run.sessionId, run.runId, stepDef.id),
                  style: btnStyle('primary', false),
                },
                t('retry'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  'data-action': 'cancel-run',
                  onClick: () => onCancel?.(run.sessionId, run.runId),
                  style: btnStyle('danger', false),
                },
                t('cancel'),
              ),
            )
          : null,
        // Public Outputs (never private reasoning chain)
        h(
          'div',
          { style: { fontSize: 12 } },
          h('div', { style: { fontWeight: 600, marginBottom: 4 } }, '公开输出'),
          (stepState.outputs || []).length === 0
            ? h('div', { style: { color: TOKENS.muted } }, stepState.summary || '暂无输出')
            : (stepState.outputs || []).map((out) =>
                h(
                  'div',
                  {
                    key: out.artifactId || out.name,
                    style: {
                      marginBottom: 8,
                      padding: 8,
                      borderRadius: TOKENS.radiusSm,
                      border: `1px solid ${TOKENS.border}`,
                    },
                  },
                  h(
                    'div',
                    { style: { fontFamily: TOKENS.fontMono, fontSize: 11, color: TOKENS.muted, marginBottom: 4 } },
                    `${out.name} · ${out.path} (${out.bytes ?? 0} B)`,
                  ),
                  out.inline
                    ? h('pre', { style: { margin: 0, whiteSpace: 'pre-wrap', fontSize: 12, fontFamily: TOKENS.fontMono } }, out.inline)
                    : h('div', { style: { fontSize: 11, color: TOKENS.muted } }, `大产物已落盘：${out.path}`),
                ),
              ),
        ),
        // Debug prompt inspector (verifies isolated prompt without parent history)
        stepState.promptPreview
          ? h(
              'div',
              null,
              h(
                'button',
                {
                  type: 'button',
                  'data-action': 'toggle-prompt',
                  onClick: () => setShowPrompt(!showPrompt),
                  style: btnStyle('default', false),
                },
                showPrompt ? t('hidePrompt') : t('debugPrompt'),
              ),
              showPrompt
                ? h(
                    'pre',
                    {
                      'data-debug-prompt': 'true',
                      style: {
                        marginTop: 6,
                        padding: 8,
                        borderRadius: TOKENS.radiusSm,
                        border: `1px solid ${TOKENS.border}`,
                        whiteSpace: 'pre-wrap',
                        fontSize: 11,
                        fontFamily: TOKENS.fontMono,
                        maxHeight: 240,
                        overflow: 'auto',
                      },
                    },
                    stepState.promptPreview,
                  )
                : null,
            )
          : null,
      )
    }

    // -----------------------------------------------------------------------
    // 5. CommandCenter (main panel, key: 'overdrive')
    // -----------------------------------------------------------------------
    function makeCommandCenter(ctx, t) {
      return function CommandCenter(props) {
        const useSessions = props?.useSessions
        const sessionsSnap = typeof useSessions === 'function' ? useSessions((s) => s) : null
        const runs = collectRunsFromSessionsSnapshot(sessionsSnap)

        const requestedRunId = useStoreValue(selectedRunStore)
        const [localSelectedRunId, setLocalSelectedRunId] = useState(null)
        // Per-run selected step map so switching runs never leaks Agent panes!
        const [stepByRun, setStepByRun] = useState({})
        const [introActive, setIntroActive] = useState(false)
        const [cmdNotice, setCmdNotice] = useState('')

        const activeRunId = requestedRunId || localSelectedRunId || runs[0]?.runId || null
        const activeRun = runs.find((r) => r.runId === activeRunId) || runs[0] || null

        useEffect(() => {
          ensureStyles()
        }, [])

        // Play 700ms intro transition once per run (disabled if prefers-reduced-motion)
        useEffect(() => {
          if (!activeRun?.runId) return
          if (prefersReducedMotion() || seenIntroRuns.has(activeRun.runId)) {
            setIntroActive(false)
            return
          }
          seenIntroRuns.add(activeRun.runId)
          setIntroActive(true)
          const timer = setTimeout(() => setIntroActive(false), 750)
          return () => clearTimeout(timer)
        }, [activeRun?.runId])

        const closePanel = () => {
          ctx.layout?.selectPanel?.(null)
          try {
            lastTriggerElement?.focus?.()
          } catch {
            // ignore focus errors
          }
        }

        // Keyboard Escape closes panel & restores focus
        useEffect(() => {
          if (typeof document === 'undefined' || !document.addEventListener) return
          const onKeyDown = (ev) => {
            if (ev.key === 'Escape') {
              closePanel()
            }
          }
          document.addEventListener('keydown', onKeyDown)
          return () => document.removeEventListener('keydown', onKeyDown)
        }, [])

        const execCmd = async (sessionId, line) => {
          if (!ctx.remote?.commands?.execute) return
          try {
            const res = await ctx.remote.commands.execute(sessionId, line, [])
            setCmdNotice(res?.value?.text || line)
          } catch (err) {
            setCmdNotice(String(err?.message || err))
          }
        }

        const selectRun = (runId) => {
          selectedRunStore.set(runId)
          setLocalSelectedRunId(runId)
          setCmdNotice('')
        }

        const activeSteps = activeRun?.plan?.steps || []
        const selectedStepId = activeRun
          ? (stepByRun[activeRun.runId] && activeRun.steps?.[stepByRun[activeRun.runId]]
              ? stepByRun[activeRun.runId]
              : activeSteps[0]?.id || null)
          : null

        const selectStep = (stepId) => {
          if (!activeRun) return
          setStepByRun((prev) => ({ ...prev, [activeRun.runId]: stepId }))
        }

        const selectedStepDef = activeSteps.find((s) => s.id === selectedStepId) || null
        const selectedStepState = selectedStepId ? activeRun?.steps?.[selectedStepId] : null

        const depths = computeStepDepths(activeSteps)
        const actual = activeRun?.compute?.actual || {}
        const intended = activeRun?.compute?.intended || {}
        const usedTokens = (actual.tokensIn || 0) + (actual.tokensOut || 0)
        const artifactsList = activeRun ? Object.values(activeRun.artifacts || {}) : []
        const logsList = activeRun?.logs || []

        return h(
          'div',
          {
            role: 'region',
            'aria-label': t('title'),
            'data-overdrive-panel': 'command-center',
            className: introActive ? 'od-intro-anim' : undefined,
            style: {
              display: 'flex',
              flexDirection: 'column',
              height: '100%',
              minHeight: 420,
              padding: 16,
              gap: 12,
              fontFamily: TOKENS.fontSans,
              color: TOKENS.text,
              background: TOKENS.bg,
              boxSizing: 'border-box',
              overflow: 'auto',
            },
          },
          // Top header
          h(
            'header',
            {
              style: {
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 10,
                paddingBottom: 10,
                borderBottom: `1px solid ${TOKENS.border}`,
                flexWrap: 'wrap',
              },
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 10 } },
              h('h2', { style: { margin: 0, fontSize: 16 } }, t('title')),
              activeRun ? h('span', { style: badgeStyle(statusColor(activeRun.status)) }, activeRun.status) : null,
              activeRun ? h('span', { style: badgeStyle(activeRun.mode === 'extreme' ? TOKENS.warning : TOKENS.accent) }, `${activeRun.mode} v${activeRun.revision}`) : null,
            ),
            h(
              'div',
              { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              introActive
                ? h(
                    'button',
                    {
                      type: 'button',
                      'data-action': 'skip-intro',
                      onClick: () => setIntroActive(false),
                      style: btnStyle('default', false),
                    },
                    t('skipTransition'),
                  )
                : null,
              activeRun && activeRun.status === 'AWAITING_APPROVAL'
                ? h(
                    'button',
                    {
                      type: 'button',
                      'data-action': 'cc-approve',
                      onClick: () => execCmd(activeRun.sessionId, `/overdrive approve ${activeRun.runId} ${activeRun.planHash}`),
                      style: btnStyle('primary', false),
                    },
                    t('approve'),
                  )
                : null,
              activeRun && activeRun.mode === 'standard' && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(activeRun.status)
                ? h(
                    'button',
                    {
                      type: 'button',
                      'data-action': 'cc-upgrade',
                      onClick: () => execCmd(activeRun.sessionId, `/overdrive upgrade ${activeRun.runId}`),
                      style: btnStyle('default', false),
                    },
                    t('upgrade'),
                  )
                : null,
              activeRun && !['COMPLETED', 'FAILED', 'CANCELLED'].includes(activeRun.status)
                ? h(
                    'button',
                    {
                      type: 'button',
                      'data-action': 'cc-cancel',
                      onClick: () => execCmd(activeRun.sessionId, `/overdrive cancel ${activeRun.runId}`),
                      style: btnStyle('danger', false),
                    },
                    t('cancel'),
                  )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  'data-action': 'cc-close',
                  onClick: closePanel,
                  style: btnStyle('default', false),
                },
                t('close'),
              ),
            ),
          ),
          cmdNotice
            ? h('div', { style: { fontSize: 12, color: TOKENS.muted } }, cmdNotice)
            : null,
          // Main body: empty state vs 3-column workbench
          runs.length === 0
            ? h(
                'div',
                {
                  'data-overdrive-empty': 'true',
                  style: {
                    padding: 32,
                    textAlign: 'center',
                    color: TOKENS.muted,
                    border: `1px dashed ${TOKENS.border}`,
                    borderRadius: TOKENS.radiusMd,
                  },
                },
                t('emptyRuns'),
              )
            : h(
                'div',
                {
                  style: {
                    display: 'grid',
                    gridTemplateColumns: '220px minmax(260px, 1fr) minmax(300px, 1.1fr)',
                    gap: 12,
                    flex: 1,
                    minHeight: 0,
                    overflow: 'hidden',
                  },
                },
                // Left column: Run list
                h(
                  'nav',
                  {
                    'aria-label': 'Runs',
                    style: {
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 6,
                      borderRight: `1px solid ${TOKENS.border}`,
                      paddingRight: 10,
                      overflow: 'auto',
                      minHeight: 0,
                    },
                  },
                  runs.map((r) => {
                    const isSelected = r.runId === activeRun?.runId
                    const stArr = Object.values(r.steps || {})
                    const done = stArr.filter((s) => s.status === 'DONE').length
                    return h(
                      'button',
                      {
                        key: r.runId,
                        type: 'button',
                        'data-run-item': r.runId,
                        'aria-current': isSelected ? 'true' : undefined,
                        onClick: () => selectRun(r.runId),
                        style: {
                          textAlign: 'left',
                          padding: 8,
                          borderRadius: TOKENS.radiusSm,
                          border: `1px solid ${isSelected ? TOKENS.accent : TOKENS.border}`,
                          background: isSelected ? TOKENS.surfaceAlt : 'transparent',
                          color: TOKENS.text,
                          cursor: 'pointer',
                        },
                      },
                      h('div', { style: { fontWeight: 600, fontSize: 12, marginBottom: 4 } }, r.plan?.goal || r.runId),
                      h(
                        'div',
                        { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11, color: TOKENS.muted } },
                        h('span', { style: { color: statusColor(r.status) } }, r.status),
                        h('span', null, `${done}/${stArr.length}`),
                      ),
                    )
                  }),
                ),
                // Center column: DAG steps & status
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 8, overflow: 'auto', minHeight: 0 } },
                  h('div', { style: { fontWeight: 700, fontSize: 14 } }, activeRun?.plan?.goal || ''),
                  activeRun?.error
                    ? h(
                        'div',
                        {
                          style: {
                            padding: 8,
                            borderRadius: TOKENS.radiusSm,
                            border: `1px solid ${TOKENS.danger}`,
                            color: TOKENS.danger,
                            fontSize: 12,
                          },
                        },
                        `${activeRun.error.code}: ${activeRun.error.message}`,
                      )
                    : null,
                  activeSteps.map((sDef) => {
                    const st = activeRun.steps?.[sDef.id] || { status: 'PENDING' }
                    const depth = depths.get(sDef.id) || 0
                    const isSel = sDef.id === selectedStepId
                    return h(
                      'button',
                      {
                        key: sDef.id,
                        type: 'button',
                        'data-step-item': sDef.id,
                        onClick: () => selectStep(sDef.id),
                        style: {
                          marginLeft: depth * 16,
                          textAlign: 'left',
                          padding: '8px 10px',
                          borderRadius: TOKENS.radiusSm,
                          border: `1px solid ${isSel ? TOKENS.accent : TOKENS.border}`,
                          background: isSel ? TOKENS.surfaceAlt : 'transparent',
                          color: TOKENS.text,
                          cursor: 'pointer',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                        },
                      },
                      h(
                        'div',
                        null,
                        h('div', { style: { fontWeight: 600, fontSize: 12 } }, `${sDef.id} · ${sDef.title}`),
                        h(
                          'div',
                          { style: { fontSize: 11, color: TOKENS.muted } },
                          `${sDef.role} · ${st.model?.provider || sDef.model?.provider}/${st.model?.model || sDef.model?.model}`,
                        ),
                      ),
                      h('span', { style: badgeStyle(statusColor(st.status)) }, st.status),
                    )
                  }),
                ),
                // Right column: AgentWindow (in-app panel)
                h(AgentWindow, {
                  run: activeRun,
                  stepDef: selectedStepDef,
                  stepState: selectedStepState,
                  onRetry: (sid, rid, stepId) => execCmd(sid, `/overdrive retry ${rid} ${stepId}`),
                  onCancel: (sid, rid) => execCmd(sid, `/overdrive cancel ${rid}`),
                  t,
                }),
              ),
          // Bottom strip: Compute Ledger, Artifacts, Logs
          activeRun
            ? h(
                'footer',
                {
                  style: {
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                    gap: 12,
                    borderTop: `1px solid ${TOKENS.border}`,
                    paddingTop: 12,
                    fontSize: 12,
                  },
                },
                // Compute Ledger
                h(
                  'div',
                  { 'data-section': 'compute-ledger' },
                  h('div', { style: { fontWeight: 700, marginBottom: 6 } }, t('computeLedger')),
                  h('div', null, `计划步骤: ${intended.steps ?? 0} | 实际派发: ${actual.dispatches ?? 0}`),
                  h(
                    'div',
                    null,
                    `Token: ${usedTokens} / ${intended.maxTokens ?? 0} (in ${actual.tokensIn ?? 0} + out ${actual.tokensOut ?? 0})`,
                  ),
                  h(
                    'div',
                    { style: { color: activeRun.mode === 'extreme' ? TOKENS.warning : TOKENS.muted } },
                    `${activeRun.mode === 'extreme' ? t('extraCompute') : '评审调用'}: ${actual.reviews ?? 0} / ${intended.reviews ?? 0}`,
                  ),
                  h('div', { style: { color: TOKENS.muted } }, `耗时: ${formatMs(actual.wallClockMs)} / ${intended.maxWallClockSec ?? 0}s`),
                ),
                // Artifacts
                h(
                  'div',
                  { 'data-section': 'artifacts' },
                  h('div', { style: { fontWeight: 700, marginBottom: 6 } }, `${t('artifacts')} (${artifactsList.length})`),
                  artifactsList.length === 0
                    ? h('div', { style: { color: TOKENS.muted } }, '暂无产物')
                    : artifactsList.slice(0, 8).map((art) =>
                        h(
                          'div',
                          { key: art.artifactId || art.path, style: { fontFamily: TOKENS.fontMono, fontSize: 11 } },
                          `${art.path} (${art.bytes ?? 0}B)`,
                        ),
                      ),
                ),
                // Logs
                h(
                  'div',
                  { 'data-section': 'logs' },
                  h('div', { style: { fontWeight: 700, marginBottom: 6 } }, `${t('logs')} (${logsList.length})`),
                  logsList.length === 0
                    ? h('div', { style: { color: TOKENS.muted } }, '暂无日志')
                    : logsList.slice(-6).map((entry, idx) =>
                        h(
                          'div',
                          { key: idx, style: { fontSize: 11, color: TOKENS.muted } },
                          `[${formatTime(entry.at)}] ${entry.message}`,
                        ),
                      ),
                ),
              )
            : null,
        )
      }
    }

    // -----------------------------------------------------------------------
    // 6. Sidebar Icon
    // -----------------------------------------------------------------------
    function OverdriveIcon() {
      return h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }),
      )
    }

    // -----------------------------------------------------------------------
    // 7. Settings (DSH settings.section + Plugins row config)
    // -----------------------------------------------------------------------
    const SETTINGS_NS = 'dsh-overdrive'

    const SETTINGS_FIELDS = [
      { key: 'maxRunsPerSession', group: 'run', kind: 'number', min: 1, max: 16, step: 1, fallback: 1 },
      { key: 'maxSteps', group: 'run', kind: 'number', min: 1, max: 64, step: 1, fallback: 12 },
      { key: 'maxAgents', group: 'run', kind: 'number', min: 1, max: 32, step: 1, fallback: 4 },
      { key: 'maxConcurrency', group: 'run', kind: 'number', min: 1, max: 32, step: 1, fallback: 2 },
      { key: 'defaultMaxTokens', group: 'run', kind: 'number', min: 1000, max: 10000000, step: 1000, fallback: 200000 },
      { key: 'defaultMaxWallClockSec', group: 'run', kind: 'number', min: 30, max: 86400, step: 1, fallback: 1800 },
      { key: 'artifactInlineBytes', group: 'advanced', kind: 'number', min: 512, max: 262144, step: 512, fallback: 16384 },
      { key: 'maxInputChars', group: 'advanced', kind: 'number', min: 1000, max: 200000, step: 1000, fallback: 20000 },
      { key: 'retentionDays', group: 'advanced', kind: 'number', min: 1, max: 365, step: 1, fallback: 30, reserved: true },
      { key: 'probes', group: 'developer', kind: 'boolean', fallback: false, restart: true },
    ]

    const SETTINGS_GROUPS = [
      ['run', 'settingsGroupRun'],
      ['advanced', 'settingsGroupAdvanced'],
      ['developer', 'settingsGroupDeveloper'],
    ]

    const unavailableSettingsStore = {
      subscribe: () => () => {},
      get: () => ({ status: 'unavailable' }),
    }

    function settingsValue(snapshot, key, fallback) {
      const value = snapshot?.value
      if (!value || value[key] === undefined) return fallback
      return value[key]
    }

    function makeSettingsDraft(snapshot) {
      const draft = {}
      for (const field of SETTINGS_FIELDS) {
        draft[field.key] = field.kind === 'boolean'
          ? Boolean(settingsValue(snapshot, field.key, field.fallback))
          : Number(settingsValue(snapshot, field.key, field.fallback))
      }
      return draft
    }

    function hasUserValue(snapshot, key) {
      const user = snapshot?.user
      return Boolean(user && typeof user === 'object' && Object.prototype.hasOwnProperty.call(user, key))
    }

    // DSH writes the whole resolved config row into the patch on save, so every
    // key becomes "user-set" even when its value still equals the default. Only
    // badge fields whose value actually differs from the schema default.
    function isCustomized(snapshot, field) {
      if (!hasUserValue(snapshot, field.key)) return false
      const value = settingsValue(snapshot, field.key, field.fallback)
      return field.kind === 'boolean'
        ? Boolean(value) !== Boolean(field.fallback)
        : Number(value) !== Number(field.fallback)
    }

    function SettingsField({ field, value, overridden, disabled, t, onChange }) {
      const inputStyle = {
        width: 170,
        padding: '4px 8px',
        borderRadius: TOKENS.radiusSm,
        border: `1px solid ${TOKENS.border}`,
        background: TOKENS.bg,
        color: TOKENS.text,
        fontFamily: TOKENS.fontMono,
        fontSize: 12,
      }
      return h(
        'div',
        {
          'data-setting': field.key,
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            padding: '10px 0',
            borderBottom: `1px solid ${TOKENS.border}`,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontWeight: 600, fontSize: 13 } }, t(`f_${field.key}`)),
          overridden ? h('span', { style: badgeStyle(TOKENS.accent) }, t('settingsOverridden')) : null,
          field.reserved ? h('span', { style: badgeStyle(TOKENS.warning) }, t('settingsReserved')) : null,
          field.restart ? h('span', { style: badgeStyle(TOKENS.warning) }, t('settingsRestartHint')) : null,
        ),
        field.kind === 'boolean'
          ? h(
              'label',
              { style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 } },
              h('input', {
                type: 'checkbox',
                checked: Boolean(value),
                disabled: disabled || field.reserved,
                onChange: (event) => onChange(Boolean(event.target.checked)),
              }),
              h('span', { style: { color: TOKENS.muted } }, t('settingsBooleanHelp')),
            )
          : h('input', {
              type: 'number',
              min: field.min,
              max: field.max,
              step: field.step,
              value: Number.isFinite(Number(value)) ? value : '',
              disabled: disabled || field.reserved,
              style: inputStyle,
              onChange: (event) => onChange(event.target.value),
            }),
        h('div', { style: { fontSize: 11, color: TOKENS.muted } }, t(`fh_${field.key}`)),
        field.reserved
          ? h('div', { style: { fontSize: 11, color: TOKENS.warning } }, t('settingsReservedHelp'))
          : null,
      )
    }

    function makeSettingsForm(t) {
      return function SettingsForm({ snapshot, mutate, close, showClose }) {
        const [draft, setDraft] = useState(() => makeSettingsDraft(snapshot))
        const [saving, setSaving] = useState(false)
        const [saved, setSaved] = useState(false)
        const [error, setError] = useState('')
        const status = snapshot?.status ?? 'loading'
        const writable = snapshot?.writable !== false
        const revision = snapshot?.revision

        useEffect(() => {
          setDraft(makeSettingsDraft(snapshot))
          setError('')
          setSaved(false)
        }, [status, revision])

        if (status === 'loading') {
          return h('div', { style: { padding: 16, color: TOKENS.muted } }, t('settingsLoading'))
        }
        if (status === 'unavailable') {
          return h('div', { style: { padding: 16, color: TOKENS.muted } }, t('settingsUnavailable'))
        }

        const setField = (key, raw) => {
          const field = SETTINGS_FIELDS.find((f) => f.key === key)
          const next = field?.kind === 'boolean' ? Boolean(raw) : raw
          setDraft((prev) => ({ ...(prev || {}), [key]: next }))
          setSaved(false)
          setError('')
        }

        const validate = () => {
          for (const field of SETTINGS_FIELDS) {
            if (field.reserved || field.kind === 'boolean') continue
            const value = Number(draft[field.key])
            if (!Number.isInteger(value) || value < field.min || value > field.max) {
              return `${t('settingsFieldInvalid')} (${field.min}–${field.max})`
            }
          }
          return ''
        }

        const save = async () => {
          if (!writable || saving) return
          const invalid = validate()
          if (invalid) {
            setError(invalid)
            return
          }
          const ops = []
          for (const field of SETTINGS_FIELDS) {
            if (field.reserved) continue
            const current = field.kind === 'boolean'
              ? Boolean(settingsValue(snapshot, field.key, field.fallback))
              : Number(settingsValue(snapshot, field.key, field.fallback))
            const next = field.kind === 'boolean'
              ? Boolean(draft[field.key])
              : Number(draft[field.key])
            if (next === current) continue
            if (field.kind !== 'boolean' && next === field.fallback && hasUserValue(snapshot, field.key)) {
              ops.push({ op: 'unset', path: [field.key] })
            } else {
              ops.push({ op: 'set', path: [field.key], value: next })
            }
          }
          if (ops.length === 0) {
            setSaved(true)
            setError('')
            return
          }
          setSaving(true)
          setError('')
          try {
            const accepted = await mutate(ops, revision)
            if (accepted) {
              setSaved(true)
              setDraft(makeSettingsDraft(snapshot))
            } else {
              setError(t('settingsSaveFailed'))
            }
          } catch {
            setError(t('settingsSaveFailed'))
          } finally {
            setSaving(false)
          }
        }

        const resetAll = async () => {
          if (!writable || saving) return
          const ops = SETTINGS_FIELDS
            .filter((field) => !field.reserved && hasUserValue(snapshot, field.key))
            .map((field) => ({ op: 'unset', path: [field.key] }))
          if (ops.length === 0) return
          setSaving(true)
          setError('')
          try {
            const accepted = await mutate(ops, revision)
            if (accepted) setSaved(true)
            else setError(t('settingsSaveFailed'))
          } catch {
            setError(t('settingsSaveFailed'))
          } finally {
            setSaving(false)
          }
        }

        return h(
          'div',
          {
            'data-overdrive-settings': 'page',
            style: {
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              color: TOKENS.text,
              fontFamily: TOKENS.fontSans,
            },
          },
          h('div', { style: { fontSize: 13, color: TOKENS.muted } }, t('settingsDesc')),
          !writable
            ? h(
                'div',
                {
                  style: {
                    padding: 8,
                    borderRadius: TOKENS.radiusSm,
                    background: TOKENS.surfaceAlt,
                    color: TOKENS.warning,
                    fontSize: 12,
                  },
                },
                t('settingsReadOnly'),
              )
            : null,
          ...SETTINGS_GROUPS.map(([group, labelKey]) =>
            h(
              'section',
              { key: group, 'data-settings-group': group },
              h(
                'div',
                {
                  style: {
                    fontWeight: 700,
                    fontSize: 12,
                    textTransform: 'uppercase',
                    letterSpacing: 1,
                    color: TOKENS.muted,
                    marginBottom: 4,
                  },
                },
                t(labelKey),
              ),
              ...SETTINGS_FIELDS.filter((field) => field.group === group).map((field) =>
                h(SettingsField, {
                  key: field.key,
                  field,
                  value: draft[field.key],
                  overridden: isCustomized(snapshot, field),
                  disabled: !writable || saving,
                  t,
                  onChange: (value) => setField(field.key, value),
                }),
              ),
            ),
          ),
          error ? h('div', { style: { color: TOKENS.danger, fontSize: 12 } }, error) : null,
          saved ? h('div', { style: { color: TOKENS.success, fontSize: 12 } }, t('settingsSaved')) : null,
          h(
            'div',
            { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 } },
            h(
              'button',
              {
                type: 'button',
                style: btnStyle('primary', !writable || saving),
                disabled: !writable || saving,
                onClick: save,
              },
              saving ? t('settingsSaving') : t('settingsSave'),
            ),
            h(
              'button',
              {
                type: 'button',
                style: btnStyle('default', !writable || saving),
                disabled: !writable || saving,
                onClick: resetAll,
              },
              t('settingsResetAll'),
            ),
            showClose && close
              ? h('button', { type: 'button', style: btnStyle('default', false), onClick: close }, t('close'))
              : null,
          ),
        )
      }
    }

    function makeSettingsPages(ctx, t) {
      const form = ctx.configForms?.get?.(SETTINGS_NS)
      const formStore = form
        ? {
            subscribe: (listener) => form.subscribe(listener),
            get: () => form.getSnapshot(),
          }
        : unavailableSettingsStore
      const SettingsForm = makeSettingsForm(t)

      function SettingsSectionPage({ close }) {
        const snapshot = useStoreValue(formStore)
        return h(SettingsForm, {
          snapshot,
          mutate: form ? (ops, revision) => form.mutate(ops, revision) : undefined,
          close,
          showClose: true,
        })
      }

      function RowConfigPage({ view, form: rowForm }) {
        if (view === 'summary') {
          return h('div', { style: { fontSize: 12, color: TOKENS.muted } }, t('settingsDesc'))
        }
        return h(SettingsForm, {
          snapshot: rowForm?.state ?? { status: 'unavailable' },
          mutate: rowForm?.mutate,
          showClose: false,
        })
      }

      return { SettingsSectionPage, RowConfigPage }
    }

    // -----------------------------------------------------------------------
    // Plugin Definition
    // -----------------------------------------------------------------------
    return {
      name: 'dsh-overdrive-client',
      inject: ['slots', 'locale', 'remote', 'remote.commands', 'layout', 'sessions', 'configForms'],
      apply(ctx) {
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => {
            const offZh = ctx.locale.register(NS, 'zh', ZH)
            const offEn = ctx.locale.register(NS, 'en', EN)
            return () => {
              offZh?.()
              offEn?.()
            }
          }, 'overdrive: locale dictionaries')
        } else {
          ctx.locale.register(NS, 'zh', ZH)
          ctx.locale.register(NS, 'en', EN)
        }

        const t = ctx.locale.bind(NS)

        const openCommandCenter = (runId) => {
          if (runId) selectedRunStore.set(runId)
          ctx.layout.selectPanel(PANEL_ID)
        }

        // Tool view: overdrive_plan (PlanCard)
        const PlanCard = makePlanCard(t)
        ctx.slots.inject('tool.call.toolview', () =>
          ctx.slots.register(
            {
              name: 'tool.call.toolview',
              key: 'overdrive_plan',
              locale: NS,
              inject: (sessionId) => ({
                approve: (runId, planHash) =>
                  ctx.remote.commands.execute(sessionId, `/overdrive approve ${runId} ${planHash}`, []),
                reject: (runId) =>
                  ctx.remote.commands.execute(sessionId, `/overdrive reject ${runId}`, []),
                open: openCommandCenter,
              }),
            },
            PlanCard,
          ),
        )

        // Tool view: overdrive_start (RunCard)
        const RunCard = makeRunCard(t)
        ctx.slots.inject('tool.call.toolview', () =>
          ctx.slots.register(
            {
              name: 'tool.call.toolview',
              key: 'overdrive_start',
              locale: NS,
              inject: (sessionId) => ({
                cancel: (runId) =>
                  ctx.remote.commands.execute(sessionId, `/overdrive cancel ${runId}`, []),
                open: openCommandCenter,
              }),
            },
            RunCard,
          ),
        )

        // Tool view: overdrive_report (ReportCard)
        const ReportCard = makeReportCard(t)
        ctx.slots.inject('tool.call.toolview', () =>
          ctx.slots.register(
            {
              name: 'tool.call.toolview',
              key: 'overdrive_report',
              locale: NS,
              inject: () => ({
                open: openCommandCenter,
              }),
            },
            ReportCard,
          ),
        )

        // Global Panel: main (Command Center)
        const CommandCenter = makeCommandCenter(ctx, t)
        ctx.slots.inject('main', function* () {
          yield ctx.slots.register(
            {
              name: 'main',
              key: PANEL_ID,
              locale: NS,
            },
            CommandCenter,
          )
        })

        // Sidebar entry
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: PANEL_ID,
              order: 100,
              label: () => t('panel'),
              locale: NS,
            },
            OverdriveIcon,
          ),
        )

        // Settings pages: Settings modal section + Plugins row config.
        const settingsPages = makeSettingsPages(ctx, t)
        const registerSettingsPages = () => {
          const offSection = ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: PANEL_ID,
                order: 60,
                label: () => t('settingsSection'),
                locale: NS,
              },
              settingsPages.SettingsSectionPage,
            ),
          )
          const offRow = ctx.slots.inject('plugins.row.config', () =>
            ctx.slots.register(
              {
                name: 'plugins.row.config',
                key: `${SETTINGS_NS}#${SETTINGS_NS}`,
                locale: NS,
              },
              settingsPages.RowConfigPage,
            ),
          )
          return () => {
            try { offSection?.() } catch { /* ignore */ }
            try { offRow?.() } catch { /* ignore */ }
          }
        }

        if (typeof ctx.configForms?.whileServed === 'function' && typeof ctx.effect === 'function') {
          ctx.effect(
            () => ctx.configForms.whileServed([SETTINGS_NS], () => registerSettingsPages()),
            'overdrive: settings pages',
          )
        } else {
          registerSettingsPages()
        }

        ctx.logger?.info?.('[dsh-overdrive] client loaded')
        if (typeof console !== 'undefined' && console.info) {
          console.info('[dsh-overdrive] client loaded')
        }
      },
    }
  },
})
