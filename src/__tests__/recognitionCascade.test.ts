import { describe, it, expect } from 'vitest'
import {
  initialTier,
  escalateTier,
  shouldSplitHorizontally,
  splitHalves,
  concatResults,
  recognizeWithCascade,
  recognizeLineWithRecognizers,
} from '../worker/recognition-cascade'
import type { CascadeResult } from '../worker/recognition-cascade'
import type { RawImage } from '../worker/tate-chu-yoko'

function image(width: number, height: number, fill = 255): RawImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(fill) }
}

describe('カスケード: 開始階層と繰り上げ', () => {
  it('文字数カテゴリで開始階層を決める', () => {
    expect(initialTier(3)).toBe(30)
    expect(initialTier(2)).toBe(50)
    expect(initialTier(1)).toBe(100)
    expect(initialTier(undefined)).toBe(100)
    expect(initialTier(3, true)).toBe(100)
  })

  it('30→50 は 25 文字以上、50→100 は 45 文字以上で繰り上げる', () => {
    expect(escalateTier(30, 24)).toBeNull()
    expect(escalateTier(30, 25)).toBe(50)
    expect(escalateTier(50, 44)).toBeNull()
    expect(escalateTier(50, 45)).toBe(100)
    expect(escalateTier(100, 200)).toBeNull()
  })
})

describe('カスケード: 左右分割の判定', () => {
  it('98文字以上かつ横長なら分割する', () => {
    expect(shouldSplitHorizontally(98, 800, 40)).toBe(true)
    expect(shouldSplitHorizontally(97, 800, 40)).toBe(false)
  })
  it('縦長・正方形は分割しない', () => {
    expect(shouldSplitHorizontally(100, 40, 800)).toBe(false)
    expect(shouldSplitHorizontally(100, 100, 100)).toBe(false)
  })
})

describe('カスケード: 画像の左右分割', () => {
  it('左は width/2 の切り捨て、右は残りで、画素を取り違えない', () => {
    const img = image(5, 2)
    // x ごとに R 値を設定（0..4）
    for (let y = 0; y < 2; y++) for (let x = 0; x < 5; x++) img.data[(y * 5 + x) * 4] = x
    const [l, r] = splitHalves(img)
    expect(l.width).toBe(2)
    expect(r.width).toBe(3)
    expect(l.height).toBe(2)
    expect(Array.from(l.data).filter((_, i) => i % 4 === 0)).toEqual([0, 1, 0, 1])
    expect(Array.from(r.data).filter((_, i) => i % 4 === 0)).toEqual([2, 3, 4, 2, 3, 4])
  })

  it('連結結果の信頼度は文字数で重み付け平均する', () => {
    const r = concatResults({ text: 'ab', confidence: 1 }, { text: 'cdef', confidence: 0.5 })
    expect(r.text).toBe('abcdef')
    expect(r.confidence).toBeCloseTo((2 * 1 + 4 * 0.5) / 6)
    expect(concatResults({ text: '', confidence: 0 }, { text: '', confidence: 0 }).confidence).toBe(0)
  })
})

describe('recognizeWithCascade', () => {
  const make = (log: string[], name: string, text: (img: RawImage) => string) =>
    async (img: RawImage): Promise<CascadeResult> => {
      log.push(`${name}:${img.width}`)
      return { text: text(img), confidence: 0.9 }
    }

  it('30文字モデルの結果が短ければそこで終了', async () => {
    const log: string[] = []
    const r = await recognizeWithCascade(image(100, 20), 3, {
      rec30: make(log, '30', () => 'あ'.repeat(24)),
      rec50: make(log, '50', () => 'x'),
      rec100: make(log, '100', () => 'x'),
    })
    expect(r.text).toBe('あ'.repeat(24))
    expect(log).toEqual(['30:100'])
  })

  it('25文字以上なら 50、45文字以上なら 100 まで繰り上げる', async () => {
    const log: string[] = []
    const r = await recognizeWithCascade(image(100, 20), 3, {
      rec30: make(log, '30', () => 'あ'.repeat(25)),
      rec50: make(log, '50', () => 'い'.repeat(45)),
      rec100: make(log, '100', () => 'う'.repeat(60)),
    })
    expect(r.text).toBe('う'.repeat(60))
    expect(log).toEqual(['30:100', '50:100', '100:100'])
  })

  it('100文字モデルが98文字以上かつ横長なら左右半分を別々に認識して連結する', async () => {
    const log: string[] = []
    const r = await recognizeWithCascade(image(801, 20), 1, {
      rec100: make(log, '100', (img) => (img.width === 801 ? 'あ'.repeat(98) : img.width === 400 ? 'L' : 'R')),
    })
    expect(r.text).toBe('LR')
    expect(log).toEqual(['100:801', '100:400', '100:401'])
  })

  it('縦長の行は98文字以上でも分割しない', async () => {
    const log: string[] = []
    const r = await recognizeWithCascade(image(20, 800), 1, {
      rec100: make(log, '100', () => 'あ'.repeat(99)),
    })
    expect(r.text).toHaveLength(99)
    expect(log).toEqual(['100:20'])
  })

  it('singleModel（モバイル）では常に 100 文字モデルのみを使う', async () => {
    const log: string[] = []
    await recognizeWithCascade(image(100, 20), 3, {
      rec30: make(log, '30', () => 'x'),
      rec100: make(log, '100', () => 'y'),
    }, true)
    expect(log).toEqual(['100:100'])
  })
})

describe('recognizeLineWithRecognizers: 縦中横は常に ON', () => {
  it('認識器へ縦中横のフラグを渡さない（認識器側が常に縦中横を処理する）', async () => {
    const calls: unknown[][] = []
    const rec = {
      recognizeLine: async (...args: unknown[]): Promise<CascadeResult> => {
        calls.push(args)
        return { text: 'あ', confidence: 0.9 }
      },
    }
    await recognizeLineWithRecognizers(image(10, 100), 3, { rec30: rec, rec50: rec, rec100: rec })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toHaveLength(1)
  })
})
