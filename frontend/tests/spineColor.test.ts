import test from 'node:test'
import assert from 'node:assert/strict'
import { lightenDarkCoverColor, paletteForColor } from '../src/spineColor.ts'

test('manual spine colors remain exact and get readable contrasting ink', () => {
  assert.equal(paletteForColor('#AA8844')?.cover, '#aa8844')
  assert.equal(paletteForColor('#080808')?.ink, '#fffaf2')
  assert.equal(paletteForColor('#ffffff')?.ink, '#241f1c')
  assert.equal(paletteForColor('not a color'), null)
})

test('only very dark automatic cover colors are gently lifted', () => {
  assert.equal(lightenDarkCoverColor('#000000'), '#5a5a5a')
  assert.notEqual(lightenDarkCoverColor('#000070'), '#000070')
  assert.equal(lightenDarkCoverColor('#b88b87'), '#b88b87')
})
