/**
 * Deterministic canonical JSON serialization and SHA-256 hashing.
 */

import { createHash } from 'node:crypto'

export function canonicalize(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? 'null' : canonicalize(item)))
    return `[${items.join(',')}]`
  }
  const keys = Object.keys(value).sort()
  const pairs = []
  for (const key of keys) {
    const v = value[key]
    if (v === undefined) continue
    pairs.push(`${JSON.stringify(key)}:${canonicalize(v)}`)
  }
  return `{${pairs.join(',')}}`
}

export function sha256Hex(text) {
  return createHash('sha256').update(String(text)).digest('hex')
}

export function hashPlan(plan) {
  return `sha256:${sha256Hex(canonicalize(plan))}`
}
