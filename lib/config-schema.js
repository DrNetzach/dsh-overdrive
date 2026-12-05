/**
 * DSH Overdrive configuration schema.
 *
 * Fields are volatile: the DSH settings form edits them live through the
 * profile patch, and the plugin reads the current values from getter objects.
 * Runtime snapshots (plan validation / run creation) decide what a given run
 * sees; later edits apply to new plans.
 */

import { loadDshModule } from './dsh.js'

const schemastery = loadDshModule('@deepseek-ai/schemastery')
const z = schemastery.default ?? schemastery

export const Config = z.object({
  maxRunsPerSession: z.number().step(1).min(1).max(16).default(1).volatile(),
  maxSteps: z.number().step(1).min(1).max(64).default(12).volatile(),
  maxAgents: z.number().step(1).min(1).max(32).default(4).volatile(),
  maxConcurrency: z.number().step(1).min(1).max(32).default(2).volatile(),
  defaultMaxTokens: z.number().step(1).min(1000).max(10000000).default(200000).volatile(),
  defaultMaxWallClockSec: z.number().step(1).min(30).max(86400).default(1800).volatile(),
  artifactInlineBytes: z.number().step(1).min(512).max(262144).default(16384).volatile(),
  maxInputChars: z.number().step(1).min(1000).max(200000).default(20000).volatile(),
  retentionDays: z.number().step(1).min(1).max(365).default(30).volatile(),
  probes: z.boolean().default(false).volatile(),
})
