import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../pipeline/api', () => ({
  pipeline: {
    ollamaEmbed: vi.fn(),
  },
}))

import { pipeline } from '../pipeline/api'
import { isBoilerplateHeading, normalizeHeadingForBoilerplate } from '../ai/boilerplateHeadings'
import { embedEntries } from '../ai/embeddings'
import { buildOutputEntries } from '../output/writer'
import type { ReviewedEntry, TocEntry } from '../pipeline/types'

const ollamaEmbed = vi.mocked(pipeline.ollamaEmbed)

describe('isBoilerplateHeading', () => {
  it.each([
    ['はじめに'],
    [' は じ め に '],
    ['\u3000はじめに\u3000'],
    ['１　はじめに'],
    ['1 はじめに'],
    ['1.はじめに'],
    ['(1)はじめに'],
    ['(2)あとがき'],
    ['「あとがき」'],
    ['参考・文献'],
    ['參考文獻'],
    ['人名索引'],
    ['序'],
    ['注'],
  ])('%s は定型見出し', (h) => {
    expect(isBoilerplateHeading(h)).toBe(true)
  })

  it.each([
    ['序章'],
    ['序章 近代国家とは'],
    ['はじめに――問題の所在'],
    ['第一章 はじめに'],
    ['日本の参考文献史'],
    [''],
    ['1'],
  ])('%s は定型見出しではない', (h) => {
    expect(isBoilerplateHeading(h)).toBe(false)
  })

  it('正規化は第N章・漢数字を落とさない', () => {
    expect(normalizeHeadingForBoilerplate('第一章 はじめに')).toBe('第一章はじめに')
    expect(normalizeHeadingForBoilerplate('(1)はじめに')).toBe('はじめに')
  })
})

function entry(seq: number, heading: string, contributor: string | null = null, level = 1): TocEntry {
  return {
    seq,
    level,
    heading_text: heading,
    page_number: seq,
    contributor,
    raw_ocr_text: '',
    source_page_index: 0,
    confidence: 1,
  }
}

describe('embedEntries と定型見出し', () => {
  beforeEach(() => {
    ollamaEmbed.mockReset()
    ollamaEmbed.mockResolvedValue([0.1, 0.2])
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it('定型見出しは埋め込まず、それ以外は埋め込む。進捗は total に到達する', async () => {
    const entries = [
      entry(1, 'はじめに', '山田 太郎'), // 著者付きでも除外
      entry(2, '第一章 壬申の乱'),
      entry(3, '参考文献'),
      entry(4, '序章 近代国家とは'),
    ]
    const progress: Array<[number, number]> = []
    const results = await embedEntries(entries, '書名', {
      onProgress: (d, t) => progress.push([d, t]),
    })

    expect(results.map((r) => r.seq)).toEqual([2, 4])
    expect(ollamaEmbed).toHaveBeenCalledTimes(2)
    expect(progress).toEqual([[1, 4], [2, 4], [3, 4], [4, 4]])
  })

  it('スキップした定型見出しも親見出しとして後続の埋め込み文字列に使われる', async () => {
    const entries = [entry(1, '付録', null, 1), entry(2, '付録A', null, 2)]
    const results = await embedEntries(entries, '書名')
    expect(results).toHaveLength(1)
    expect(results[0].embed_text).toBe('書名 / 付録 / 付録A')
  })

  it('スキップ行は entries.jsonl 相当の JSON で embedding キーが出力されない', async () => {
    const entries = [entry(1, 'あとがき'), entry(2, '第一章')]
    const results = await embedEntries(entries, '書名')
    const out = buildOutputEntries(
      'b1',
      entries.map((e) => ({ ...e, reviewed: true, edited: false }) as ReviewedEntry),
      results
    )
    const json = out.map((o) => JSON.parse(JSON.stringify(o)))
    expect('embedding' in json[0]).toBe(false)
    expect(json[0].heading_text).toBe('あとがき')
    expect(json[1].embedding).toEqual([0.1, 0.2])
  })
})
