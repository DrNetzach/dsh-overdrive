/**
 * Host module resolver for @deepseek-ai/dsh-session.
 *
 * External plugins MUST NOT import a bundled copy of @deepseek-ai/dsh-session
 * because appendPluginRecord accesses Session's private field (#appendRecord)
 * and JS private-field brand checks reject any second module instance.
 */

import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'

let sessionModule
let resolvedAnchor = null
const extraModules = new Map()

function anchors() {
  const list = [
    process.argv[1],
    process.resourcesPath
      ? join(process.resourcesPath, 'app.asar', 'dsh', 'package.json')
      : undefined,
    process.resourcesPath
      ? join(process.resourcesPath, 'app.asar', 'package.json')
      : undefined,
    process.resourcesPath
      ? join(process.resourcesPath, 'app', 'dsh', 'package.json')
      : undefined,
    process.resourcesPath
      ? join(process.resourcesPath, 'app', 'package.json')
      : undefined,
    process.resourcesPath
      ? join(process.resourcesPath, 'runtime', 'cli', 'package.json')
      : undefined,
    join(dirname(process.execPath), 'resources', 'app.asar', 'dsh', 'package.json'),
    join(dirname(process.execPath), 'resources', 'app', 'package.json'),
    join(dirname(process.execPath), 'resources', 'runtime', 'cli', 'package.json'),
    process.execPath,
  ].filter(Boolean)

  return [...new Set(list)]
}

/**
 * Synchronously resolve any host-owned DSH package (same module instance the
 * host loaded). Used for @deepseek-ai/schemastery so Config schemas share the
 * loader's schema implementation.
 */
export function loadDshModule(name) {
  if (extraModules.has(name)) return extraModules.get(name)
  let last
  const tried = []
  for (const anchor of anchors()) {
    tried.push(anchor)
    try {
      const req = createRequire(anchor)
      const mod = req(name)
      extraModules.set(name, mod)
      return mod
    } catch (error) {
      last = error
    }
  }
  throw new Error(
    `无法解析宿主 ${name}；已尝试 ${tried.join(', ')}；最后错误：${last?.message}`,
  )
}

/**
 * Synchronously resolve the host process's @deepseek-ai/dsh-session instance.
 * Works on Node 22+/24 via require(ESM).
 */
export function loadDshSessionSync() {
  if (sessionModule) return sessionModule
  let last
  const tried = []
  for (const anchor of anchors()) {
    tried.push(anchor)
    try {
      const req = createRequire(anchor)
      sessionModule = req('@deepseek-ai/dsh-session')
      resolvedAnchor = anchor
      return sessionModule
    } catch (error) {
      last = error
    }
  }
  throw new Error(
    `无法解析宿主 @deepseek-ai/dsh-session；已尝试 ${tried.join(', ')}；最后错误：${last?.message}`,
  )
}

/**
 * Async fallback when require(ESM) throws ERR_REQUIRE_ESM.
 */
export async function loadDshSessionAsync() {
  if (sessionModule) return sessionModule
  let last
  const tried = []
  for (const anchor of anchors()) {
    tried.push(anchor)
    try {
      const req = createRequire(anchor)
      const entry = req.resolve('@deepseek-ai/dsh-session')
      sessionModule = await import(pathToFileURL(entry).href)
      resolvedAnchor = anchor
      return sessionModule
    } catch (error) {
      last = error
    }
  }
  throw new Error(
    `无法解析宿主 @deepseek-ai/dsh-session；已尝试 ${tried.join(', ')}；最后错误：${last?.message}`,
  )
}

/** For tests: inject a mock dsh-session module. */
export function setDshSessionForTest(mod, anchor = '<test>') {
  sessionModule = mod
  resolvedAnchor = anchor
}

/** For tests: inject any host module (e.g. @deepseek-ai/schemastery). */
export function setDshModuleForTest(name, mod) {
  extraModules.set(name, mod)
}

export function getDshSessionResolutionInfo() {
  return {
    resolved: Boolean(sessionModule),
    anchor: resolvedAnchor,
    argv1: process.argv[1] ?? null,
    execPath: process.execPath ?? null,
    resourcesPath: process.resourcesPath ?? null,
    anchors: anchors(),
  }
}
