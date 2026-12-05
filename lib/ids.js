/**
 * Globally unique identifier generators for Overdrive entities.
 * Uses crypto.randomUUID() (never Date.now() for uniqueness).
 */

import { randomUUID } from 'node:crypto'

export function newRunId() {
  return `od-${randomUUID()}`
}

export function newApprovalId() {
  return `ap-${randomUUID()}`
}

export function newDispatchId() {
  return `dp-${randomUUID()}`
}

export function newArtifactId() {
  return `art-${randomUUID()}`
}
