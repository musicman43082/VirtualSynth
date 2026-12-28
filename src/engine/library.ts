// Patch library: validation/migration, the user's saved patches and performances
// (localStorage), and JSON import/export.

import { analogLayer, defaultFx, FM_ALGOS, FM_OPS, fmLayer, MAX_LAYERS, MAX_PARTS, newId, newPart, sampleLayer, type FMOp, type Layer, type Part, type Patch, type Performance } from './types'

const LIBRARY_KEY = 'virtsyn.library.v1'
const PERF_LIBRARY_KEY = 'virtsyn.performances.v1'
const FILE_FORMAT = 'virtsyn-patch'
const FILE_VERSION = 2

// Closest six-operator algorithm for each of the original four-operator ones.
const LEGACY_ALGO = [2, 5, 4, 3, 9, 12, 7, 13]

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function normalizeLayer(raw: unknown): Layer | null {
  if (!isObj(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id : newId()
  if (raw.type === 'analog') {
    const d = analogLayer()
    return { ...d, ...raw, id, amp: { ...d.amp, ...(raw.amp as object) }, lfo: { ...d.lfo, ...(raw.lfo as object) }, fenv: { ...d.fenv, ...(raw.fenv as object) } } as Layer
  }
  if (raw.type === 'sample') {
    const d = sampleLayer()
    return { ...d, ...raw, id, amp: { ...d.amp, ...(raw.amp as object) }, lfo: { ...d.lfo, ...(raw.lfo as object) } } as Layer
  }
  if (raw.type === 'fm') {
    const d = fmLayer()
    const rawOps = Array.isArray(raw.ops) ? raw.ops : []
    const silent: FMOp = { ratio: 1, level: 0, env: { a: 0.002, d: 0.3, s: 0, r: 0.3 } }
    const ops: FMOp[] = []
    for (let i = 0; i < FM_OPS; i++) {
      const o = rawOps[i]
      ops.push(isObj(o) ? { ...silent, ...o, env: { ...silent.env, ...(o.env as object) } } : { ...silent, env: { ...silent.env } })
    }
    let algorithm = typeof raw.algorithm === 'number' ? raw.algorithm : d.algorithm
    if (rawOps.length === 4) algorithm = LEGACY_ALGO[algorithm] ?? 3
    if (!(algorithm >= 0 && algorithm < FM_ALGOS.length)) algorithm = 0
    return { ...d, ...raw, id, algorithm, ops, amp: { ...d.amp, ...(raw.amp as object) }, lfo: { ...d.lfo, ...(raw.lfo as object) } } as Layer
  }
  return null
}

/** Validate an untrusted patch object and fill in anything missing. Returns null if it isn't a patch. */
export function normalizePatch(raw: unknown): Patch | null {
  if (!isObj(raw) || !Array.isArray(raw.layers)) return null
  const layers = raw.layers.map(normalizeLayer).filter((l): l is Layer => l !== null).slice(0, MAX_LAYERS)
  const d = defaultFx()
  const fx = isObj(raw.fx) ? raw.fx : {}
  return {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : 'Untitled',
    category: typeof raw.category === 'string' ? raw.category : undefined,
    master: typeof raw.master === 'number' ? Math.min(1, Math.max(0, raw.master)) : 0.8,
    layers,
    fx: {
      chorus: { ...d.chorus, ...(fx.chorus as object) },
      delay: { ...d.delay, ...(fx.delay as object) },
      reverb: { ...d.reverb, ...(fx.reverb as object) },
    },
  }
}

/** Deep copy with fresh layer ids, so a loaded patch never shares state with the library copy. */
export function clonePatch(p: Patch): Patch {
  const c = structuredClone(p)
  for (const l of c.layers) l.id = newId()
  return c
}

export function loadUserPatches(): Patch[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? '[]')
    if (Array.isArray(raw)) return raw.map(normalizePatch).filter((p): p is Patch => p !== null)
  } catch {
    // unreadable library: start empty rather than fail
  }
  return []
}

/** Returns false if the browser refused the write (storage full or disabled). */
export function storeUserPatches(list: Patch[]): boolean {
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

/** Insert or replace by name, keeping the list sorted. */
export function upsertPatch(list: Patch[], patch: Patch): Patch[] {
  const p = { ...clonePatch(patch), category: 'User' }
  return [...list.filter((x) => x.name !== p.name), p].sort((a, b) => a.name.localeCompare(b.name))
}

// ---------------------------------------------------------------- performances

const num = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback)

/** Validate an untrusted performance object. Returns null if no part of it is usable. */
export function normalizePerformance(raw: unknown): Performance | null {
  if (!isObj(raw) || !Array.isArray(raw.parts)) return null
  const parts: Part[] = []
  for (const p of raw.parts.slice(0, MAX_PARTS)) {
    if (!isObj(p)) continue
    const patch = normalizePatch(p.patch)
    if (!patch) continue
    const lo = Math.round(num(p.lo, 0, 127, 0))
    parts.push({
      id: typeof p.id === 'string' ? p.id : newId(),
      enabled: p.enabled !== false,
      level: num(p.level, 0, 1, 0.8),
      pan: num(p.pan, -1, 1, 0),
      transpose: Math.round(num(p.transpose, -36, 36, 0)),
      lo,
      hi: Math.max(lo, Math.round(num(p.hi, 0, 127, 127))),
      patch,
    })
  }
  if (!parts.length) return null
  return {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : 'Untitled',
    category: typeof raw.category === 'string' ? raw.category : undefined,
    master: num(raw.master, 0, 1, 1),
    parts,
  }
}

/** A performance that plays one patch across the whole keyboard. */
export const singlePerformance = (patch: Patch): Performance => ({ name: patch.name, master: 1, parts: [newPart(patch)] })

/** Deep copy with fresh part and layer ids. */
export function clonePerformance(p: Performance): Performance {
  return { ...p, parts: p.parts.map((part) => ({ ...part, id: newId(), patch: clonePatch(part.patch) })) }
}

export function loadUserPerformances(): Performance[] {
  try {
    const raw = JSON.parse(localStorage.getItem(PERF_LIBRARY_KEY) ?? '[]')
    if (Array.isArray(raw)) return raw.map(normalizePerformance).filter((p): p is Performance => p !== null)
  } catch {
    // unreadable library: start empty rather than fail
  }
  return []
}

/** Returns false if the browser refused the write (storage full or disabled). */
export function storeUserPerformances(list: Performance[]): boolean {
  try {
    localStorage.setItem(PERF_LIBRARY_KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

/** Insert or replace by name, keeping the list sorted. */
export function upsertPerformance(list: Performance[], perf: Performance): Performance[] {
  const p = { ...clonePerformance(perf), category: 'User' }
  return [...list.filter((x) => x.name !== p.name), p].sort((a, b) => a.name.localeCompare(b.name))
}

function download(filename: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const safeName = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'patch'

export function exportPatch(patch: Patch) {
  download(`${safeName(patch.name)}.virtsyn.json`, { format: FILE_FORMAT, version: FILE_VERSION, patch })
}

export function exportBank(patches: Patch[]) {
  download('virtsyn-bank.virtsyn.json', { format: FILE_FORMAT, version: FILE_VERSION, patches })
}

/** Read a single-patch or bank file. Throws if nothing in it is a patch. */
export async function importFile(file: File): Promise<Patch[]> {
  const data: unknown = JSON.parse(await file.text())
  let candidates: unknown[]
  if (Array.isArray(data)) candidates = data
  else if (isObj(data) && Array.isArray(data.patches)) candidates = data.patches
  else if (isObj(data) && isObj(data.patch)) candidates = [data.patch]
  else candidates = [data]
  const patches = candidates.map(normalizePatch).filter((p): p is Patch => p !== null)
  if (!patches.length) throw new Error('no patches in file')
  return patches
}
