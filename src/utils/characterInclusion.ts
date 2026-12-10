/**
 * 異体字包摂（character inclusion）
 * 旧字体・異体字・互換文字などを新字体・標準的な字形へ正規化する。
 *
 * 変換表は NDLOCR-Lite v2.0.0 同梱の character_inclusion_mapping.csv（4,905 行）。
 * 出典は国立国会図書館 tugidigi-web の jd_book.json（ndl-lab/tugidigi-web）の char filter で、
 * 実装も ndlocr-lite v2.0.0 の character_inclusion.py と同じ規則に従う:
 *   1. 2文字以上の変換元（52 件）を、長い一致を優先して先に置換する
 *   2. その結果に対して 1 文字の変換元を 1 コードポイントずつ置換する
 * 判定はコードポイント単位（サロゲートペアを分割しない）。
 */

import mappingCsv from '../config/character_inclusion_mapping.csv?raw'

export interface InclusionTables {
  /** 1コードポイントの変換元 → 変換先 */
  single: Map<string, string>
  /** 2コードポイント以上の変換元 → 変換先（長さの降順に並べた変換元リストを別に持つ） */
  multi: Map<string, string>
  /** multi の変換元を長さ（コードポイント数）の降順に並べたもの */
  multiSources: string[]
}

/** CSV（source,target,source_codepoints,target_codepoints）から変換表を作る。ヘッダー行は読み飛ばす */
export function parseInclusionCsv(csv: string): InclusionTables {
  const single = new Map<string, string>()
  const multi = new Map<string, string>()
  const lines = csv.split(/\r?\n/)
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line) continue
    // 変換元・変換先にカンマや引用符は含まれない（元データで確認済み）ため単純分割でよい
    const [source, target] = line.split(',')
    if (!source || target === undefined) continue
    if (Array.from(source).length === 1) single.set(source, target)
    else multi.set(source, target)
  }
  const multiSources = [...multi.keys()].sort(
    (a, b) => Array.from(b).length - Array.from(a).length
  )
  return { single, multi, multiSources }
}

/** 変換表を使って正規化する（テストから任意の表を渡せるよう分離） */
export function applyInclusion(text: string, tables: InclusionTables): string {
  if (!text) return text
  const { single, multi, multiSources } = tables

  let result = text
  if (multiSources.length > 0) {
    // 位置ごとに、長い変換元から順に前方一致を試す（正規表現の選択肢を長さ降順に並べた場合と同じ挙動）
    const chars = Array.from(result)
    let out = ''
    let i = 0
    while (i < chars.length) {
      let replaced = false
      for (const src of multiSources) {
        const len = Array.from(src).length
        if (i + len > chars.length) continue
        if (chars.slice(i, i + len).join('') === src) {
          out += multi.get(src)!
          i += len
          replaced = true
          break
        }
      }
      if (!replaced) {
        out += chars[i]
        i++
      }
    }
    result = out
  }

  let out = ''
  for (const ch of result) {
    out += single.get(ch) ?? ch
  }
  return out
}

let cachedTables: InclusionTables | null = null

function getTables(): InclusionTables {
  if (!cachedTables) cachedTables = parseInclusionCsv(mappingCsv)
  return cachedTables
}

/** テキストへ異体字包摂を適用する（同梱の変換表を使用） */
export function applyCharacterInclusion(text: string): string {
  return applyInclusion(text, getTables())
}
