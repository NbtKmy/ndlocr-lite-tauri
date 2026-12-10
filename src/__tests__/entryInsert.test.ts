import { describe, it, expect } from 'vitest'
import { insertEntry } from '../views/entryInsert'
import type { ReviewedEntry } from '../pipeline/types'

const mk = (seq: number, level: number, page: number, text: string): ReviewedEntry => ({
  seq, level, heading_text: text, page_number: null, contributor: null, raw_ocr_text: '',
  source_page_index: page, confidence: 1, reviewed: true, edited: false,
})

// 削除で seq に欠番がある状態（1, 3, 7）
const base = [mk(1, 1, 0, 'A'), mk(3, 2, 1, 'B'), mk(7, 3, 2, 'C')]

describe('insertEntry', () => {
  it('選択行の上に挿入し、階層とページを引き継ぎ、seq を振り直す', () => {
    const r = insertEntry(base, 'above', 3)
    expect(r.entries.map(e => e.heading_text)).toEqual(['A', '', 'B', 'C'])
    expect(r.entries.map(e => e.seq)).toEqual([1, 2, 3, 4])
    expect(r.newSeq).toBe(2)
    expect(r.entries[1]).toMatchObject({ level: 2, source_page_index: 1, edited: true })
  })

  it('選択行の下に挿入する', () => {
    const r = insertEntry(base, 'below', 3)
    expect(r.entries.map(e => e.heading_text)).toEqual(['A', 'B', '', 'C'])
    expect(r.newSeq).toBe(3)
    expect(r.entries[2]).toMatchObject({ level: 2, source_page_index: 1 })
  })

  it('最下部に追加する（階層2・表示中ページ）', () => {
    const r = insertEntry(base, 'end', 3, 5)
    expect(r.entries.map(e => e.heading_text)).toEqual(['A', 'B', 'C', ''])
    expect(r.newSeq).toBe(4)
    expect(r.entries[3]).toMatchObject({ level: 2, source_page_index: 5 })
  })

  it('選択行が無い・見つからない場合は末尾に追加する', () => {
    expect(insertEntry(base, 'above', null).newSeq).toBe(4)
    expect(insertEntry(base, 'below', 99).entries[3].heading_text).toBe('')
  })

  it('空のリストにも追加できる', () => {
    const r = insertEntry([], 'end', null)
    expect(r.entries).toHaveLength(1)
    expect(r.newSeq).toBe(1)
  })

  it('元の配列を変更しない', () => {
    const copy = JSON.parse(JSON.stringify(base))
    insertEntry(base, 'above', 7)
    expect(base).toEqual(copy)
  })
})
