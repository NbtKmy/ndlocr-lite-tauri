import { describe, it, expect } from 'vitest'
import { suppressOverlappingRegions, nmsByIou, DET_CONF_THRESHOLD } from '../worker/layout-postprocess'

const box = (classIndex: number, x1: number, y1: number, x2: number, y2: number) => ({ classIndex, x1, y1, x2, y2 })

describe('レイアウト検出: 同一クラス重なり抑制', () => {
  it('信頼度のしきい値は上流既定の 0.25', () => {
    expect(DET_CONF_THRESHOLD).toBe(0.25)
  })

  it('小さい方が大きい方に90%以上含まれていれば小さい方を除く', () => {
    const big = box(1, 0, 0, 100, 100)
    const small = box(1, 10, 10, 50, 50) // 完全に内包
    expect(suppressOverlappingRegions([small, big])).toEqual([big])
  })

  it('交差/小さい方の面積が90%未満なら両方残す', () => {
    const a = box(1, 0, 0, 100, 100)
    const b = box(1, 50, 0, 150, 100) // 小さい方に対する交差率は 50%
    expect(suppressOverlappingRegions([a, b])).toHaveLength(2)
  })

  it('クラスが異なる矩形は抑制しない', () => {
    const line = box(1, 0, 0, 100, 100)
    const block = box(0, 10, 10, 50, 50)
    expect(suppressOverlappingRegions([line, block])).toHaveLength(2)
  })

  it('入力の順序を保って返す', () => {
    const a = box(1, 0, 0, 10, 100)
    const b = box(1, 20, 0, 30, 100)
    const c = box(1, 40, 0, 50, 100)
    expect(suppressOverlappingRegions([c, a, b])).toEqual([c, a, b])
  })

  it('同面積の重複は上流と同じく抑制されない', () => {
    const a = box(1, 0, 0, 100, 100)
    expect(suppressOverlappingRegions([a, { ...a }])).toHaveLength(2)
  })

  it('threshold=0 では何も抑制しない', () => {
    const big = box(1, 0, 0, 100, 100)
    const small = box(1, 10, 10, 50, 50)
    expect(suppressOverlappingRegions([big, small], 0)).toHaveLength(2)
  })
})

describe('レイアウト検出: クラス非依存の IoU NMS', () => {
  const sb = (x1: number, y1: number, x2: number, y2: number, score: number) => ({ x1, y1, x2, y2, score })

  it('同じ位置に別クラスで二重検出された行は信頼度の高い方だけ残す', () => {
    const lineMain = { ...box(1, 10, 10, 60, 200), score: 0.6 }
    const lineTitle = { ...box(16, 10, 10, 60, 200), score: 0.9 }
    // 同一クラス抑制では別クラスなので両方残る
    expect(suppressOverlappingRegions([lineMain, lineTitle])).toHaveLength(2)
    expect(nmsByIou([lineMain, lineTitle])).toEqual([lineTitle])
  })

  it('IoU がしきい値未満なら両方残す（隣り合う行）', () => {
    const a = sb(0, 0, 30, 200, 0.9)
    const b = sb(30, 0, 60, 200, 0.8) // 接するだけで IoU 0
    expect(nmsByIou([a, b])).toHaveLength(2)
  })

  it('IoU が 0.2 以上なら信頼度の低い方を除く', () => {
    const a = sb(0, 0, 100, 100, 0.9)
    const b = sb(40, 0, 140, 100, 0.8) // IoU = 6000/14000 ≈ 0.43
    expect(nmsByIou([a, b])).toEqual([a])
  })

  it('入力の順序を保つ', () => {
    const a = sb(0, 0, 10, 10, 0.5)
    const b = sb(100, 0, 110, 10, 0.9)
    expect(nmsByIou([a, b])).toEqual([a, b])
  })
})
