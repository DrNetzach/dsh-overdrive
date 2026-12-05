/**
 * Immutable RunState construction and state-machine transitions (Section 6.2).
 *
 * Every helper returns a fresh object so snapshots written to
 * `plugin:overdrive/run` are always self-contained whole values.
 */

import { newRunId } from './ids.js'

export const RUN_STATUSES = new Set([
  'AWAITING_APPROVAL',
  'QUEUED',
  'RUNNING',
  'REVIEWING',
  'INTEGRATING',
  'COMPLETED',
  'PAUSED',
  'NEEDS_ATTENTION',
  'FAILED',
  'CANCELLED',
])

export const STEP_STATUSES = new Set([
  'PENDING',
  'READY',
  'DISPATCHED',
  'SETTLED',
  'REVIEWED',
  'DONE',
  'FAILED',
  'NEEDS_ATTENTION',
])

export const TERMINAL_RUN_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELLED'])
export const TERMINAL_STEP_STATUSES = new Set(['DONE', 'FAILED'])

export function isTerminalRunStatus(status) {
  return TERMINAL_RUN_STATUSES.has(status)
}

export function isTerminalStepStatus(status) {
  return TERMINAL_STEP_STATUSES.has(status)
}

export function isReviewRole(role) {
  return typeof role === 'string' && role.toLowerCase().startsWith('review')
}

export function createRunState(sessionId, plan, planHash, runId = newRunId(), now = Date.now()) {
  const steps = {}
  let reviewCount = 0
  for (const step of plan.steps) {
    if (isReviewRole(step.role)) reviewCount++
    steps[step.id] = {
      id: step.id,
      title: step.title,
      role: step.role,
      model: { ...step.model },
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

  return {
    runId,
    sessionId: String(sessionId),
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    status: 'AWAITING_APPROVAL',
    mode: plan.compute.mode,
    plan,
    revision: 1,
    planHash,
    approval: null,
    jobId: null,
    steps,
    artifacts: {},
    compute: {
      intended: {
        steps: plan.steps.length,
        reviews: reviewCount,
        maxTokens: plan.compute.maxTokens,
        maxWallClockSec: plan.compute.maxWallClockSec,
        maxAgents: plan.compute.maxAgents,
        maxConcurrency: plan.compute.maxConcurrency,
      },
      actual: {
        dispatches: 0,
        reviews: 0,
        tokensIn: 0,
        tokensOut: 0,
        wallClockMs: 0,
      },
    },
    delivery: null,
    error: null,
    statusReason: null,
    logs: [],
  }
}

export function transition(run, to, reason = null, now = Date.now()) {
  if (!RUN_STATUSES.has(to)) {
    throw new Error(`Invalid run status: ${to}`)
  }
  const next = {
    ...run,
    status: to,
    updatedAt: now,
    ...(reason !== null ? { statusReason: String(reason) } : {}),
  }
  if (to === 'RUNNING' && !next.startedAt) {
    next.startedAt = now
  }
  if (isTerminalRunStatus(to)) {
    next.finishedAt = now
    if (next.startedAt) {
      next.compute = {
        ...next.compute,
        actual: {
          ...next.compute.actual,
          wallClockMs: Math.max(0, now - next.startedAt),
        },
      }
    }
  }
  return next
}

export function updateStep(run, stepId, patch, now = Date.now()) {
  const prev = run.steps?.[stepId]
  if (!prev) {
    throw new Error(`Unknown stepId: ${stepId}`)
  }
  if (patch.status && !STEP_STATUSES.has(patch.status)) {
    throw new Error(`Invalid step status: ${patch.status}`)
  }
  return {
    ...run,
    updatedAt: now,
    steps: {
      ...run.steps,
      [stepId]: {
        ...prev,
        ...patch,
      },
    },
  }
}

export function recordApproval(run, approval, now = Date.now()) {
  return {
    ...run,
    updatedAt: now,
    approval: {
      ...approval,
      decidedAt: approval.decidedAt ?? now,
    },
  }
}

export function setJobId(run, jobId, now = Date.now()) {
  return {
    ...run,
    updatedAt: now,
    jobId: jobId ? String(jobId) : null,
  }
}

export function addComputeActual(run, delta = {}, now = Date.now()) {
  const prev = run.compute.actual
  const nextActual = {
    dispatches: prev.dispatches + (delta.dispatches ?? 0),
    reviews: prev.reviews + (delta.reviews ?? 0),
    tokensIn: prev.tokensIn + (delta.tokensIn ?? 0),
    tokensOut: prev.tokensOut + (delta.tokensOut ?? 0),
    wallClockMs: run.startedAt ? Math.max(0, now - run.startedAt) : prev.wallClockMs,
  }
  return {
    ...run,
    updatedAt: now,
    compute: {
      ...run.compute,
      actual: nextActual,
    },
  }
}

export function addArtifacts(run, artifactsList, now = Date.now()) {
  if (!Array.isArray(artifactsList) || artifactsList.length === 0) return run
  const nextArtifacts = { ...run.artifacts }
  for (const art of artifactsList) {
    if (art?.artifactId) {
      nextArtifacts[art.artifactId] = art
    }
  }
  return {
    ...run,
    updatedAt: now,
    artifacts: nextArtifacts,
  }
}

export function setDelivery(run, delivery, now = Date.now()) {
  return {
    ...run,
    updatedAt: now,
    delivery,
  }
}

export function setRunError(run, code, message, details = null, now = Date.now()) {
  return {
    ...run,
    updatedAt: now,
    error: {
      code: String(code),
      message: String(message),
      ...(details ? { details } : {}),
    },
  }
}

export function appendLog(run, message, now = Date.now()) {
  const prev = Array.isArray(run.logs) ? run.logs : []
  const nextLogs = [...prev.slice(-49), { at: now, message: String(message) }]
  return {
    ...run,
    updatedAt: now,
    logs: nextLogs,
  }
}

export function totalTokensUsed(run) {
  const a = run?.compute?.actual
  if (!a) return 0
  return (a.tokensIn || 0) + (a.tokensOut || 0)
}
