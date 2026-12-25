import test from 'node:test'
import assert from 'node:assert/strict'
import { languageGroup } from '../src/bookLanguages.ts'

test('language filters keep missing languages identifiable', () => {
  assert.equal(languageGroup('en'), 'en')
  assert.equal(languageGroup('es'), 'es')
  assert.equal(languageGroup('fr'), 'fr')
  assert.equal(languageGroup(null), 'unknown')
  assert.equal(languageGroup(undefined), 'unknown')
})
