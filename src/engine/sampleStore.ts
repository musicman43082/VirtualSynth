// Keeps the user's own samples (recordings and loaded audio files) in IndexedDB,
// so patches that use them still work after a reload.

import type { SampleData } from './samples'

const DB = 'virtsyn'
const STORE = 'samples'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode)
      const req = fn(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

const isSample = (v: unknown): v is SampleData => {
  const s = v as SampleData
  return !!s && typeof s.id === 'string' && Array.isArray(s.channels) && s.channels.length > 0 && s.channels.every((c) => c instanceof Float32Array)
}

export async function loadStoredSamples(): Promise<SampleData[]> {
  const all = await run<unknown[]>('readonly', (s) => s.getAll())
  return all.filter(isSample).map((s) => ({ ...s, builtin: false }))
}

export const storeSample = (s: SampleData) => run('readwrite', (st) => st.put(s))
export const deleteStoredSample = (id: string) => run('readwrite', (st) => st.delete(id))
