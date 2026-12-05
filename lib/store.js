/**
 * Session projection registration for key 'overdrive' (Section 5.4, 6.4).
 *
 * Whole-value rule: each 'plugin:overdrive/run' event carries a complete RunState
 * snapshot that replaces state.runs[run.runId]. Unrelated events MUST return the
 * exact same state reference.
 */

import { z } from 'zod'
import { OVERDRIVE_EVENT_TYPE, OVERDRIVE_PROJECTION_KEY } from './events.js'

const StateSchema = z.object({
  runs: z.record(z.string(), z.unknown()),
})

export function registerOverdriveProjection(ctx) {
  return ctx.sessionProjections.register({
    key: OVERDRIVE_PROJECTION_KEY,
    stateSchema: StateSchema,
    init: () => ({ runs: {} }),
    apply(state, event) {
      if (!event || event.type !== OVERDRIVE_EVENT_TYPE) return state
      const run = event.data?.run
      if (!run || typeof run !== 'object' || !run.runId) return state
      return {
        ...state,
        runs: {
          ...state.runs,
          [run.runId]: run,
        },
      }
    },
    wire: {
      viewSchema: StateSchema,
      view: (state) => state,
    },
    stateVersion: 1,
  })
}
