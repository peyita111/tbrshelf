import test from 'node:test'
import assert from 'node:assert/strict'
import { availableMoods, bookHasMood } from '../src/bookMoods.ts'

test('moods require explicit labels or descriptions of the book', () => {
  const cozy = { status: 'to_read' as const, genre_tags: [], synopsis: 'A cozy romance about two friends.' }
  const house = { status: 'to_read' as const, genre_tags: ['Fiction'], synopsis: 'She moved into a cozy house.' }
  const tagged = { status: 'to_read' as const, genre_tags: ['Haunting'], synopsis: null }
  const spanish = { status: 'to_read' as const, genre_tags: ['Divertida'], synopsis: null }
  assert.equal(bookHasMood(cozy, 'cozy'), true)
  assert.equal(bookHasMood(house, 'cozy'), false)
  assert.equal(bookHasMood(tagged, 'haunting'), true)
  assert.equal(bookHasMood(spanish, 'funny'), true)
  assert.deepEqual(availableMoods([cozy, house, tagged]).map((mood) => mood.key), ['cozy', 'haunting'])
})
