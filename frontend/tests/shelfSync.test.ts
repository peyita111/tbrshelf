import test from 'node:test'
import assert from 'node:assert/strict'
import { createShelfWriteTracker } from '../src/shelfSync.ts'

test('a refresh is discarded when a write begins or finishes while it is loading', () => {
  const writes = createShelfWriteTracker()
  const beforeWrite = writes.snapshot()
  const finishWrite = writes.begin()
  assert.equal(writes.isCurrent(beforeWrite), false)
  assert.equal(writes.snapshot(), null)
  finishWrite()
  assert.equal(writes.isCurrent(beforeWrite), false)
  assert.equal(writes.isCurrent(writes.snapshot()), true)
})

test('overlapping writes keep refreshes paused until all have finished', () => {
  const writes = createShelfWriteTracker()
  const first = writes.begin()
  const second = writes.begin()
  first()
  first()
  assert.equal(writes.snapshot(), null)
  second()
  assert.equal(writes.isCurrent(writes.snapshot()), true)
})
