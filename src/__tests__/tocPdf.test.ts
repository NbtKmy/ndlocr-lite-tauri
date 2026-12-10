import { describe, it, expect } from 'vitest'
import { prepareTocPdfEntries } from '../output/tocPdf'
import type { ReviewedEntry } from '../pipeline/types'

const entry: ReviewedEntry = {
  seq: 1,
  level: 2,
  heading_text: '國體の本義',
  page_number: 3,
  contributor: '澤田 廣',
  raw_ocr_text: '',
  source_page_index: 0,
  confidence: 0.9,
  reviewed: true,
  edited: false,
}

describe('目次PDFの描画テキスト', () => {
  it('見出し・著者を新字体にする', () => {
    const [r] = prepareTocPdfEntries([entry])
    expect(r).toEqual({ level: 2, heading: '国体の本義', contributor: '沢田 広' })
  })

  it('著者が null / 空なら null', () => {
    expect(prepareTocPdfEntries([{ ...entry, contributor: null }])[0].contributor).toBeNull()
    expect(prepareTocPdfEntries([{ ...entry, contributor: '' }])[0].contributor).toBeNull()
  })

  it('入力エントリを書き換えない', () => {
    prepareTocPdfEntries([entry])
    expect(entry.heading_text).toBe('國體の本義')
  })
})
