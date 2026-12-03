import { assert, test } from 'orca/testing'
import type { JsonValue } from 'orca'
import { readSnapshot, writeSnapshot } from './state-store.ts'

const bytes = (value: JsonValue): number => new TextEncoder().encode(JSON.stringify(value)).length

test('a full legacy snapshot and an applied WAL survive partial page writes and interrupted commits', async () => {
  const item = { name: '手工命名', locked: true }
  const legacy = { records: { locked: item }, pending: null, padding: '' }
  legacy.padding = 'x'.repeat(256 * 1024 - bytes(legacy) - 33)
  const values = new Map<string, JsonValue>()
  let failKey: string | null = null
  let limit = Infinity
  let writes = 0
  const storage = {
    async get(key: string) { return values.get(key) ?? null },
    async set(key: string, value: JsonValue) {
      assert.ok(bytes(value) <= 256 * 1024, 'every individual storage value must fit')
      if (key === failKey || bytes(value) > limit) throw new Error('storage refused the write')
      values.set(key, value)
      writes++
    }
  }
  const wal = { ...legacy, pending: { id: 'example', before: 'before', after: 'Example｜After', at: 1 } }
  await writeSnapshot(storage, legacy)
  assert.equal(writes, 1)
  failKey = 'state-v3-0-2'
  await assert.rejects(writeSnapshot(storage, wal))
  assert.deepEqual(await readSnapshot(storage), legacy)
  failKey = null
  await writeSnapshot(storage, wal)
  assert.deepEqual(values.get('state-v2'), legacy)
  assert.deepEqual(await readSnapshot(storage), wal)
  const priorWrites = writes
  await writeSnapshot(storage, wal)
  assert.equal(writes, priorWrites)
  // A change to the final field updates one page and its index.
  await writeSnapshot(storage, { ...wal, pending: { ...wal.pending, at: 2 } })
  assert.equal(writes, priorWrites + 2)
  await writeSnapshot(storage, wal)

  const completed = { ...wal, pending: null, records: { ...legacy.records, example: { name: 'Example｜After' } } }
  failKey = 'state-v3-index'
  await assert.rejects(writeSnapshot(storage, completed))
  assert.deepEqual(await readSnapshot(storage), wal)
  failKey = null
  await writeSnapshot(storage, completed)
  assert.deepEqual(await readSnapshot(storage), completed)
  limit = 1
  await assert.rejects(writeSnapshot(storage, wal))
  assert.deepEqual(await readSnapshot(storage), completed)
  const index = values.get('state-v3-index') as { slots: number[] }
  values.delete(`state-v3-${index.slots[1]}-1`)
  await assert.rejects(readSnapshot(storage), (e) => (e as { code: string }).code === 'state_unreadable')
})

test('page boundaries preserve multibyte names, surrogate pairs, quotes and backslashes', async () => {
  const values = new Map<string, JsonValue>()
  const storage = {
    async get(key: string) { return values.get(key) ?? null },
    async set(key: string, value: JsonValue) {
      assert.ok(bytes(value) <= 256 * 1024)
      values.set(key, value)
    }
  }
  const text = 'a'.repeat(40 * 1024 - 2) + '🌙' + '\\"漢\u0009'.repeat(60_000)
  await writeSnapshot(storage, text)
  assert.equal(await readSnapshot(storage), text)
})
