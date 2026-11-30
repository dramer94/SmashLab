// Body-line joints (Session.pose) live in IndexedDB by session id, not localStorage:
// 5 min of doubles is ~100-250 KB, and localStorage keeps 12 whole sessions.
// Every call fails soft (private mode, blocked storage): the scan just isn't kept.

import type { PoseTrack } from "./types"

const DB = "smashlab-pose"
const STORE = "pose"

let dbPromise: Promise<IDBDatabase> | null = null

function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error("IndexedDB blocked"))
  }).catch((e) => {
    dbPromise = null
    throw e
  })
  return dbPromise
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db()
  return new Promise<T>((resolve, reject) => {
    const req = fn(d.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export async function savePose(id: string, pose: PoseTrack): Promise<boolean> {
  try { await run("readwrite", (s) => s.put(pose, id)); return true } catch { return false }
}

export async function loadPose(id: string): Promise<PoseTrack | null> {
  try {
    const p = (await run("readonly", (s) => s.get(id))) as PoseTrack | undefined
    return p && p.v === 1 && Array.isArray(p.runs) ? p : null
  } catch { return null }
}

export async function deletePose(id: string): Promise<void> {
  try { await run("readwrite", (s) => s.delete(id)) } catch { /* nothing kept */ }
}
