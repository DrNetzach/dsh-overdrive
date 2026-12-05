/**
 * Utility helpers: atomic file writes, path containment, hashing, text extraction.
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

export async function writeFileAtomic(filePath, content) {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true })
  const tmpPath = `${filePath}.${randomUUID()}.tmp`
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', flag: 'wx' })
    await rename(tmpPath, filePath)
  } finally {
    await rm(tmpPath, { force: true }).catch(() => {})
  }
}

export async function sha256File(filePath) {
  const buf = await readFile(filePath)
  return createHash('sha256').update(buf).digest('hex')
}

export async function fileExists(filePath) {
  try {
    const info = await stat(filePath)
    return info.isFile()
  } catch {
    return false
  }
}

export function safeJoin(baseDir, ...segments) {
  const base = resolve(baseDir)
  const target = resolve(base, ...segments)
  const rel = relative(base, target)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`PATH_OUT_OF_BOUNDS: "${target}" escapes "${base}"`)
  }
  return target
}

export function toPosixRel(baseDir, targetPath) {
  return relative(resolve(baseDir), resolve(targetPath)).split(sep).join('/')
}

export function extractText(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim()
}

export function truncateText(text, maxChars = 20000) {
  const s = String(text ?? '')
  if (s.length <= maxChars) return s
  return `${s.slice(0, maxChars)}\n[truncated]`
}

export function sleep(ms, signal) {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason ?? new Error('aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolvePromise()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      rejectPromise(signal.reason ?? new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function getWorkspaceRoot(session, planWorkspace = '.') {
  const sessionCwd = session?.header?.cwd || process.cwd()
  if (!planWorkspace || planWorkspace === '.') return resolve(sessionCwd)
  return safeJoin(sessionCwd, planWorkspace)
}

export function getRunDir(workspaceRoot, runId) {
  return safeJoin(workspaceRoot, '.dsh-overdrive', 'runs', runId)
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  return `${(ms / 60000).toFixed(1)}m`
}

export function formatErrorMessage(err) {
  if (!err) return 'unknown error'
  if (typeof err === 'string') return err
  return err.message || String(err)
}
