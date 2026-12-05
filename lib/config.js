/**
 * Default configuration and normalization for DSH Overdrive.
 * Defaults follow DECISIONS.md #4: 4 agents, concurrency 2, 200k tokens per run.
 */

export const DEFAULT_CONFIG = Object.freeze({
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
})

function positiveInt(value, fallback, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const n = Math.floor(value)
  if (n < min) return min
  if (n > max) return max
  return n
}

export function resolveConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const maxAgents = positiveInt(src.maxAgents, DEFAULT_CONFIG.maxAgents, 1, 32)
  const maxConcurrency = positiveInt(src.maxConcurrency, DEFAULT_CONFIG.maxConcurrency, 1, maxAgents)
  return {
    maxRunsPerSession: positiveInt(src.maxRunsPerSession, DEFAULT_CONFIG.maxRunsPerSession, 1, 16),
    maxSteps: positiveInt(src.maxSteps, DEFAULT_CONFIG.maxSteps, 1, 64),
    maxAgents,
    maxConcurrency,
    defaultMaxTokens: positiveInt(src.defaultMaxTokens, DEFAULT_CONFIG.defaultMaxTokens, 1000, 10_000_000),
    defaultMaxWallClockSec: positiveInt(src.defaultMaxWallClockSec, DEFAULT_CONFIG.defaultMaxWallClockSec, 30, 86_400),
    artifactInlineBytes: positiveInt(src.artifactInlineBytes, DEFAULT_CONFIG.artifactInlineBytes, 512, 262_144),
    maxInputChars: positiveInt(src.maxInputChars, DEFAULT_CONFIG.maxInputChars, 1000, 200_000),
    retentionDays: positiveInt(src.retentionDays, DEFAULT_CONFIG.retentionDays, 1, 365),
    probes: src.probes === true,
  }
}
