/**
 * Default configuration and live normalization for DSH Overdrive.
 * Defaults follow DECISIONS.md #4: 4 agents, concurrency 2, 200k tokens per run.
 *
 * Settings are volatile: a Host config field may be a getter object
 * (`.get()`), so `resolveConfig` returns an enumerable getter facade rather
 * than copying values. New plans see the current values; a run keeps the
 * limits already written into its approved plan.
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

function readValue(value, fallback) {
  if (value && typeof value.get === 'function') {
    const current = value.get()
    return current === undefined ? fallback : current
  }
  return value === undefined ? fallback : value
}

function positiveInt(value, fallback, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const n = Math.floor(value)
  if (n < min) return min
  if (n > max) return max
  return n
}

/**
 * Return a live, enumerable config facade over the Host config object.
 * @param {object} raw Host Config (plain values or volatile getter objects).
 * @returns {object} object with getters for every known setting.
 */
export function resolveConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const config = {}

  Object.defineProperties(config, {
    maxRunsPerSession: {
      enumerable: true,
      get: () => positiveInt(
        readValue(src.maxRunsPerSession, DEFAULT_CONFIG.maxRunsPerSession),
        DEFAULT_CONFIG.maxRunsPerSession,
        1,
        16,
      ),
    },
    maxSteps: {
      enumerable: true,
      get: () => positiveInt(
        readValue(src.maxSteps, DEFAULT_CONFIG.maxSteps),
        DEFAULT_CONFIG.maxSteps,
        1,
        64,
      ),
    },
    maxAgents: {
      enumerable: true,
      get: () => positiveInt(
        readValue(src.maxAgents, DEFAULT_CONFIG.maxAgents),
        DEFAULT_CONFIG.maxAgents,
        1,
        32,
      ),
    },
    maxConcurrency: {
      enumerable: true,
      get: () => positiveInt(
        readValue(src.maxConcurrency, DEFAULT_CONFIG.maxConcurrency),
        DEFAULT_CONFIG.maxConcurrency,
        1,
        config.maxAgents,
      ),
    },
    defaultMaxTokens: {
      enumerable: true,
      get: () => positiveInt(
        readValue(src.defaultMaxTokens, DEFAULT_CONFIG.defaultMaxTokens),
        DEFAULT_CONFIG.defaultMaxTokens,
        1000,
        10000000,
      ),
    },
    defaultMaxWallClockSec: {
      enumerable: true,
      get: () => positiveInt(
        readValue(src.defaultMaxWallClockSec, DEFAULT_CONFIG.defaultMaxWallClockSec),
        DEFAULT_CONFIG.defaultMaxWallClockSec,
        30,
        86400,
      ),
    },
    artifactInlineBytes: {
      enumerable: true,
      get: () => positiveInt(
        readValue(src.artifactInlineBytes, DEFAULT_CONFIG.artifactInlineBytes),
        DEFAULT_CONFIG.artifactInlineBytes,
        512,
        262144,
      ),
    },
    maxInputChars: {
      enumerable: true,
      get: () => positiveInt(
        readValue(src.maxInputChars, DEFAULT_CONFIG.maxInputChars),
        DEFAULT_CONFIG.maxInputChars,
        1000,
        200000,
      ),
    },
    retentionDays: {
      enumerable: true,
      get: () => positiveInt(
        readValue(src.retentionDays, DEFAULT_CONFIG.retentionDays),
        DEFAULT_CONFIG.retentionDays,
        1,
        365,
      ),
    },
    probes: {
      enumerable: true,
      get: () => readValue(src.probes, DEFAULT_CONFIG.probes) === true,
    },
  })

  return config
}
