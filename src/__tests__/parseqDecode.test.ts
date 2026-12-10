import { describe, it, expect } from 'vitest'
import {
  decodeJapaneseLogits,
  removeAsciiSpacesAroundJapanesePunctuation,
  meanConfidence,
} from '../worker/parseq-decode'

/** 指定インデックスが最大になるロジット列を作る */
function logitsFor(indices: number[], vocabSize: number): Float32Array {
  const out = new Float32Array(indices.length * vocabSize)
  indices.forEach((idx, pos) => {
    out[pos * vocabSize + idx] = 10
  })
  return out
}

describe('PARSeq デコード', () => {
  const charList = ['あ', 'い', 'う', 'え']

  it('インデックス i を charList[i-1] に対応させ、0 で打ち切る', () => {
    const logits = logitsFor([1, 2, 0, 3], 5)
    const r = decodeJapaneseLogits(logits, 4, 5, charList)
    expect(r.text).toBe('あい')
    expect(r.confidences).toHaveLength(2)
    expect(r.confidences[0]).toBeGreaterThan(0.9)
  })

  it('連続する同一文字を重複除去しない（PARSeq は CTC ではない）', () => {
    const logits = logitsFor([1, 1, 2, 2, 2, 0], 5)
    expect(decodeJapaneseLogits(logits, 6, 5, charList).text).toBe('ああいいい')
  })

  it('先頭が終端なら空文字', () => {
    const r = decodeJapaneseLogits(logitsFor([0, 1], 5), 2, 5, charList)
    expect(r).toEqual({ text: '', confidences: [] })
  })

  it('終端が無ければ全位置を読む', () => {
    expect(decodeJapaneseLogits(logitsFor([4, 3], 5), 2, 5, charList).text).toBe('えう')
  })
})

describe('「、」「。」前後の ASCII スペース除去', () => {
  it('前後のスペースを除去する', () => {
    expect(removeAsciiSpacesAroundJapanesePunctuation('あ 、い。 う')).toBe('あ、い。う')
    expect(removeAsciiSpacesAroundJapanesePunctuation('あ 。 い 、 う')).toBe('あ。い、う')
  })
  it('それ以外のスペースは残す', () => {
    expect(removeAsciiSpacesAroundJapanesePunctuation('A B 、C')).toBe('A B、C')
  })
})

describe('meanConfidence', () => {
  it('平均を返し、空なら 0', () => {
    expect(meanConfidence([0.5, 1])).toBe(0.75)
    expect(meanConfidence([])).toBe(0)
  })
})
