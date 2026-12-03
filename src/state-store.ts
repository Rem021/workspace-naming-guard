// Orca commits one private storage key atomically. Each changed page goes to its inactive slot.
// Only the final index write makes the new snapshot visible to a restarted worker.
import type { JsonValue } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'

type Storage = Pick<OrcaWorkerApi['storage'], 'get' | 'set'>
type Slot = 0 | 1
type Index = { slots: Slot[]; length: number }

const LEGACY_KEY = 'state-v2'
const INDEX_KEY = 'state-v3-index'
const SINGLE_VALUE_BYTES = 256 * 1024
// Each UTF-16 code unit needs at most six bytes when JSON-encoded as a string, including a
// split surrogate. This leaves room for the two quotes on every individually stored page.
const PAGE_UNITS = 40 * 1024

function fitsOneValue(json: string): boolean {
  if (json.length <= SINGLE_VALUE_BYTES / 3) return true
  let bytes = json.length
  for (const char of json) {
    if (bytes > SINGLE_VALUE_BYTES) return false
    const unit = char.charCodeAt(0)
    // A BMP character needs one to three bytes. A surrogate pair already contributed two
    // code units to json.length and needs two more bytes. JSON.stringify escapes lone surrogates.
    if (unit > 0x7ff) bytes += 2
    else if (unit > 0x7f) bytes++
  }
  return bytes <= SINGLE_VALUE_BYTES
}

async function indexOf(storage: Storage): Promise<Index | null> {
  const raw = await storage.get(INDEX_KEY)
  if (raw === null || raw === undefined) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) throw { code: 'state_unreadable' }
  const { slots, length } = raw
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 ||
      !Array.isArray(slots) || slots.length !== Math.ceil(length / PAGE_UNITS) ||
      slots.length > 1024 || !slots.every((slot) => slot === 0 || slot === 1)) {
    throw { code: 'state_unreadable' }
  }
  return { slots: slots as Slot[], length }
}

function pageKey(slot: Slot, page: number): string {
  return `state-v3-${slot}-${page}`
}

export async function readSnapshot(storage: Storage): Promise<JsonValue | null> {
  const index = await indexOf(storage)
  if (!index) return (await storage.get(LEGACY_KEY)) ?? null
  const chunks: string[] = []
  for (const [i, slot] of index.slots.entries()) {
    const chunk = await storage.get(pageKey(slot, i))
    if (typeof chunk !== 'string' || chunk.length !== Math.min(PAGE_UNITS, index.length - i * PAGE_UNITS)) {
      throw { code: 'state_unreadable' }
    }
    chunks.push(chunk)
  }
  try {
    return JSON.parse(chunks.join(''))
  } catch {
    throw { code: 'state_unreadable' }
  }
}

export async function writeSnapshot(storage: Storage, state: JsonValue): Promise<void> {
  const serialized = JSON.stringify(state)
  const index = await indexOf(storage)
  try {
    if (!index && fitsOneValue(serialized)) {
      await storage.set(LEGACY_KEY, state)
      return
    }
    const slots: Slot[] = []
    let changed = index?.length !== serialized.length
    for (let i = 0; i * PAGE_UNITS < serialized.length; i++) {
      const chunk = serialized.slice(i * PAGE_UNITS, (i + 1) * PAGE_UNITS)
      const active = index?.slots[i]
      if (active !== undefined && chunk === await storage.get(pageKey(active, i))) {
        slots.push(active)
        continue
      }
      const next = active === 0 ? 1 : 0
      await storage.set(pageKey(next, i), chunk)
      slots.push(next)
      changed = true
    }
    if (changed) await storage.set(INDEX_KEY, { slots, length: serialized.length })
  } catch {
    // Keep titles and the host's raw error text out of diagnostic logs.
    throw { code: 'state_write_failed' }
  }
}
