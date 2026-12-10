import { describe, it, expect } from 'vitest'
import { applyCharacterInclusion, applyInclusion, parseInclusionCsv } from '../utils/characterInclusion'

describe('異体字包摂: 同梱の変換表', () => {
  it('旧字体を新字体に変換する', () => {
    expect(applyCharacterInclusion('國體')).toBe('国体')
  })

  it('互換文字を標準字形に変換する', () => {
    expect(applyCharacterInclusion('㈠㈡㈢')).toBe('一二三')
  })

  it('変換表にない文字はそのまま残す', () => {
    expect(applyCharacterInclusion('第一章 abc、123。')).toBe('第一章 abc、123。')
  })

  it('空文字はそのまま返す', () => {
    expect(applyCharacterInclusion('')).toBe('')
  })

  it('2文字以上の変換元（ギリシャ文字の綴り）を1文字変換より先に置換する', () => {
    // Αυ → Au は2文字の変換。Α, υ 単独の変換があっても先に2文字側が適用される
    expect(applyCharacterInclusion('Αυ')).toBe('Au')
    expect(applyCharacterInclusion('Γχ')).toBe('Nch')
  })

  it('変換先が複数文字になっても文字数を数え直して続行する', () => {
    expect(applyCharacterInclusion('ΓχΑυ')).toBe('NchAu')
  })
})

describe('異体字包摂: 変換ロジック', () => {
  const tables = parseInclusionCsv(
    ['source,target,source_codepoints,target_codepoints', 'ab,X,,', 'abc,Y,,', 'b,Z,,', 'c,W,,', '𠮷,吉,,', ''].join('\n')
  )

  it('長い一致を優先する（abc は ab より先に試す）', () => {
    expect(applyInclusion('abc', tables)).toBe('Y')
    expect(applyInclusion('abd', tables)).toBe('Xd')
  })

  it('複数文字の変換後に1文字の変換を適用する', () => {
    // 'ab' → 'X' の後、残った 'b' 'c' は1文字変換の対象
    expect(applyInclusion('bc', tables)).toBe('ZW')
  })

  it('サロゲートペアの文字をコードポイント単位で扱う', () => {
    expect(applyInclusion('𠮷野家', tables)).toBe('吉野家')
    // サロゲートペアを分割して壊さない
    expect(applyInclusion('𠮷𠮷', tables)).toBe('吉吉')
    expect(applyInclusion('😀ab', tables)).toBe('😀X')
  })

  it('CSV のヘッダー行と空行を読み飛ばす', () => {
    expect(tables.single.get('b')).toBe('Z')
    expect(tables.multi.get('ab')).toBe('X')
    expect(tables.single.has('source')).toBe(false)
  })
})
