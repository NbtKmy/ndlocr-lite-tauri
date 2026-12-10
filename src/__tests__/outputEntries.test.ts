import { describe, it, expect } from 'vitest'
import { buildOutputEntries } from '../output/writer'
import { buildEmbedText } from '../ai/embeddings'
import type { ReviewedEntry, TocEntry } from '../pipeline/types'

const base = {
  seq: 1,
  level: 1,
  heading_text: '國體の本義',
  page_number: 3,
  contributor: '澤田 廣',
  raw_ocr_text: '',
  source_page_index: 0,
  confidence: 0.9,
  reviewed: true,
  edited: false,
}

describe('OutputEntry の新字体出力', () => {
  it('heading_text / contributor は新字体、原文は *_original に残す', () => {
    const [r] = buildOutputEntries('b1', [base as ReviewedEntry], [])
    expect(r.heading_text).toBe('国体の本義')
    expect(r.heading_text_original).toBe('國體の本義')
    expect(r.contributor).toBe('沢田 広')
    expect(r.contributor_original).toBe('澤田 廣')
    expect(r.id).toBe('b1:1')
    expect(r.book_id).toBe('b1')
  })

  it('contributor が null なら contributor / contributor_original とも null', () => {
    const [r] = buildOutputEntries('b1', [{ ...base, contributor: null } as ReviewedEntry], [])
    expect(r.contributor).toBeNull()
    expect(r.contributor_original).toBeNull()
  })

  it('raw_ocr_text は変換しない・*_normalized は出力しない', () => {
    const [r] = buildOutputEntries('b1', [{ ...base, raw_ocr_text: '國體' } as ReviewedEntry], [])
    expect(r.raw_ocr_text).toBe('國體')
    expect(r).not.toHaveProperty('heading_text_normalized')
    expect(r).not.toHaveProperty('contributor_normalized')
  })

  it('入力エントリ（review.json の内容）を書き換えない', () => {
    const input = { ...base } as ReviewedEntry
    buildOutputEntries('b1', [input], [])
    expect(input.heading_text).toBe('國體の本義')
    expect(input.contributor).toBe('澤田 廣')
  })

  it('既に新字体なら原文と同じ値になる', () => {
    const [r] = buildOutputEntries('b1', [{ ...base, heading_text: '国体', contributor: null } as ReviewedEntry], [])
    expect(r.heading_text).toBe('国体')
    expect(r.heading_text_original).toBe('国体')
  })

  it('埋め込み結果を seq で結び付ける', () => {
    const [r] = buildOutputEntries('b1', [base as ReviewedEntry], [{ seq: 1, embedding: [0.1], embed_text: 'x' }])
    expect(r.embedding).toEqual([0.1])
  })
})

describe('埋め込み入力テキストの正規化', () => {
  it('見出し・著者・親見出しは正規化し、書籍タイトルはそのまま使う', () => {
    const parents = new Map<number, string>([[1, '國民の章']])
    const entry = { ...base, level: 2 } as TocEntry
    expect(buildEmbedText(entry, '舊體の書', parents)).toBe('舊體の書 / 国民の章 / 国体の本義 / 沢田 広')
  })
})
