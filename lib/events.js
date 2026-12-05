/**
 * Durable session record writer & projection reader (Section 5.3, 6.3).
 *
 * Single source of truth: every state transition writes a whole-value
 * RunState snapshot via appendPluginRecord(session, 'plugin:overdrive/run', { run }).
 */

import { loadDshSessionSync } from './dsh.js'

export const OVERDRIVE_EVENT_TYPE = 'plugin:overdrive/run'
export const OVERDRIVE_PROJECTION_KEY = 'overdrive'

export function writeRun(_ctx, session, run) {
  if (!session) throw new Error('session is required to write overdrive run')
  if (!run?.runId) throw new Error('run.runId is required')
  const { appendPluginRecord } = loadDshSessionSync()
  // Clone to guarantee plain lossless JSON snapshot
  const snapshot = JSON.parse(JSON.stringify(run))
  const seq = appendPluginRecord(session, OVERDRIVE_EVENT_TYPE, { run: snapshot })
  return Number(seq)
}

export function readRuns(ctx, session) {
  if (!session) return {}
  const state = ctx.sessionProjections.stateOf(session, OVERDRIVE_PROJECTION_KEY)
  if (!state || typeof state !== 'object' || !state.runs || typeof state.runs !== 'object') {
    return {}
  }
  return state.runs
}

export function readRun(ctx, session, runId) {
  const runs = readRuns(ctx, session)
  return runs[runId] ?? null
}

export function findLatestRun(ctx, session) {
  const runs = Object.values(readRuns(ctx, session))
  if (runs.length === 0) return null
  runs.sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
  return runs[0]
}
