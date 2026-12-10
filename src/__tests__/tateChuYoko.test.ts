import { describe, it, expect } from 'vitest'
import {
  segmentBlocks,
  countHorizontalComponents,
  detectTcyFlags,
  detectAndFixTateChuYoko,
  readWithTateChuYoko,
  cropRows,
  DEFAULT_TCY_PARAMS,
} from '../worker/tate-chu-yoko'
import type { RawImage, TcyLineReader } from '../worker/tate-chu-yoko'

/** 白地に黒の矩形 [x0,x1) × [y0,y1) を描いた画像 */
function drawImage(width: number, height: number, rects: Array<[number, number, number, number]>): RawImage {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (const [x0, x1, y0, y1] of rects) {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const o = (y * width + x) * 4
        data[o] = data[o + 1] = data[o + 2] = 0
      }
    }
  }
  return { width, height, data }
}

describe('縦中横: ブロック分割', () => {
  it('インクのある行の連続をブロックにまとめる', () => {
    const img = drawImage(20, 60, [[5, 15, 5, 15], [5, 15, 40, 50]])
    expect(segmentBlocks(img, 5)).toEqual([[5, 15], [40, 50]])
  })

  it('segMinGap 未満の隙間で隔てられたブロックは統合する', () => {
    // 行 5-10 と 12-15 の隙間は 2 行（< 5）
    const img = drawImage(20, 60, [[5, 15, 5, 10], [5, 15, 12, 15], [5, 15, 40, 50]])
    expect(segmentBlocks(img, 5)).toEqual([[5, 15], [40, 50]])
    // 隙間と同じ値を指定すれば統合されない（隙間 2 は < 2 でない）
    expect(segmentBlocks(img, 2)).toEqual([[5, 10], [12, 15], [40, 50]])
  })

  it('下端まで続くブロックを閉じる', () => {
    const img = drawImage(20, 30, [[5, 15, 20, 30]])
    expect(segmentBlocks(img, 5)).toEqual([[20, 30]])
  })

  it('インクが無い（真っ白な）画像ではブロックなし', () => {
    expect(segmentBlocks(drawImage(20, 30, []), 5)).toEqual([])
  })
})

describe('縦中横: 横方向の成分数', () => {
  it('離れた縦棒の数を数える', () => {
    const two = drawImage(30, 10, [[3, 7, 0, 10], [15, 21, 0, 10]])
    expect(countHorizontalComponents(two, 0.1)).toBe(2)
    const one = drawImage(30, 10, [[3, 21, 0, 10]])
    expect(countHorizontalComponents(one, 0.1)).toBe(1)
    const three = drawImage(30, 10, [[1, 4, 0, 10], [10, 13, 0, 10], [20, 23, 0, 10]])
    expect(countHorizontalComponents(three, 0.1)).toBe(3)
  })

  it('インクが無ければ 0', () => {
    expect(countHorizontalComponents(drawImage(30, 10, []), 0.1)).toBe(0)
  })

  it('最大値に対する比が閾値以下の薄い列はインクとみなさない', () => {
    // 濃い棒（高さ10）と薄い棒（高さ1）。比 0.1 では 1 <= 10*0.1 なので薄い方は無視される
    const img = drawImage(30, 10, [[3, 7, 0, 10], [15, 20, 0, 1]])
    expect(countHorizontalComponents(img, 0.1)).toBe(1)
  })
})

describe('縦中横: ブロック判定', () => {
  it('横に2成分以上あり、高さが行幅×0.75 以下のブロックのみ縦中横', () => {
    // 幅 40。ブロック0: 横に1成分（通常の縦書き文字）、ブロック1: 横に2成分（縦中横）
    const img = drawImage(40, 100, [[10, 30, 5, 35], [8, 14, 50, 58], [24, 32, 50, 58]])
    const blocks = segmentBlocks(img, 5)
    expect(blocks).toEqual([[5, 35], [50, 58]])
    expect(detectTcyFlags(img, blocks, DEFAULT_TCY_PARAMS)).toEqual([false, true])
  })

  it('ブロックが高すぎる（行幅×0.75 超）場合は縦中横にしない', () => {
    const img = drawImage(40, 100, [[8, 14, 10, 60], [24, 32, 10, 60]])
    const blocks = segmentBlocks(img, 5)
    expect(detectTcyFlags(img, blocks, DEFAULT_TCY_PARAMS)).toEqual([false])
  })

  it('cropRows は指定行を新しいバッファにコピーする', () => {
    const img = drawImage(4, 4, [[0, 4, 2, 3]])
    const c = cropRows(img, 2, 3)
    expect(c.height).toBe(1)
    expect(Array.from(c.data.slice(0, 4))).toEqual([0, 0, 0, 255])
  })
})

describe('縦中横: 認識結果の採否', () => {
  // 幅40・高さ100 の縦書き行。ブロック: [5,35) 通常、[50,58) 縦中横、[75,95) 通常
  const lineImg = drawImage(40, 100, [
    [10, 30, 5, 35],
    [8, 14, 50, 58],
    [24, 32, 50, 58],
    [10, 30, 75, 95],
  ])

  function fakeReader(log: string[], fullText: string): TcyLineReader {
    return {
      async readWithConfidence(img, rotate) {
        log.push(`${rotate ? 'rot' : 'norot'}:${img.height}`)
        if (img.height === 100 && rotate) return { text: fullText, confidences: Array.from(fullText, () => 0.8) }
        if (!rotate) return { text: '30', confidences: [0.9, 0.9] }
        return { text: 'X', confidences: [0.7] }
      },
    }
  }

  it('縦中横ブロックを回転なしで読み直し、前後の通常ブロックと連結する（文字数が増えるとき）', async () => {
    const log: string[] = []
    const r = await detectAndFixTateChuYoko(lineImg, fakeReader(log, 'あい'))
    expect(r.text).toBe('X30X')
    expect(r.confidences).toHaveLength(4)
    // 全体 → 前グループ(5..50 = 45行) → 縦中横ブロック（余白付き 8+margin5*2=18行）→ 後グループ(58..95 = 37行)
    expect(log).toEqual(['rot:100', 'rot:45', 'norot:18', 'rot:37'])
  })

  it('連結結果が全体認識より長くなければ全体認識を採用する', async () => {
    const r = await detectAndFixTateChuYoko(lineImg, fakeReader([], 'あいうえお'))
    expect(r.text).toBe('あいうえお')
  })

  it('全体認識が空なら再認識しない', async () => {
    const log: string[] = []
    const r = await detectAndFixTateChuYoko(lineImg, fakeReader(log, ''))
    expect(r.text).toBe('')
    expect(log).toHaveLength(1)
  })

  it('縦中横ブロックが無ければ全体認識を返す', async () => {
    const plain = drawImage(40, 100, [[10, 30, 5, 35], [10, 30, 60, 90]])
    const log: string[] = []
    const r = await detectAndFixTateChuYoko(plain, fakeReader(log, 'あい'))
    expect(r.text).toBe('あい')
    expect(log).toHaveLength(1)
  })

  it('行幅が minLineWidth 未満なら判定しない', async () => {
    const narrow = drawImage(20, 100, [[2, 6, 50, 58], [12, 18, 50, 58]])
    const log: string[] = []
    const reader: TcyLineReader = {
      async readWithConfidence(_img, rotate) {
        log.push(String(rotate))
        return { text: 'あ', confidences: [1] }
      },
    }
    await detectAndFixTateChuYoko(narrow, reader)
    expect(log).toEqual(['true'])
  })

  it('横長の行は縦中横判定を行わず通常認識する', async () => {
    const wide = drawImage(100, 40, [[8, 14, 5, 15]])
    const log: string[] = []
    const r = await readWithTateChuYoko(wide, fakeReader(log, 'あい'))
    expect(log).toEqual(['rot:40'])
    expect(r.text).toBe('X') // fakeReader は高さ100以外では 'X' を返す
  })
})
