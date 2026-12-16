/**
 * 定型見出し（はじめに・あとがき・参考文献 など、どの書籍にもある見出し）の判定。
 *
 * 目的: これらの目次エントリには埋め込みを計算しない（entries.jsonl の `embedding` を欠損させる。
 * 行自体は出力する）。
 *
 * 理由: チャンク埋め込みの入力は「書名 / 親見出し / 見出し / 著者」の形で書名を前置きするため、
 * 定型見出しのベクトルは見出しの内容ではなく書名で決まってしまう。そのため書名に近い検索語で
 * 検索すると、本文の章より定型見出しの行（「参考文献」「おわりに」など）が上位に来てしまう
 * （検索ノイズ）。82冊1,510行で計測すると、定型見出しは全行の2.5%だが
 * 上位10件に占める割合は5.4%だった。
 *
 * 判定は「正規化後の完全一致」のみ。「序章　近代国家とは」「はじめに――問題の所在」のように
 * 内容を含む見出しは対象外（本文を表す見出しなので埋め込みを残す）。
 * 著者名（contributor）が付いているかどうかは判定に使わない。執筆者名付きの「はじめに」も除外する。
 */
import { applyCharacterInclusion } from '../utils/characterInclusion'

/**
 * 見出しを定型見出しの判定用に正規化する。
 * NFKC → 異体字包摂（參考文獻 → 参考文献 など）→ 空白・句読点・括弧・ダッシュ類・中黒などの除去 →
 * 先頭の列挙番号（ASCII 数字。「1 はじめに」「(1)はじめに」「1.はじめに」）の除去。
 * 「第N章」や漢数字の番号は除去しない（「第一章 はじめに」は定型見出しではない）。
 */
export function normalizeHeadingForBoilerplate(s: string): string {
  const normalized = applyCharacterInclusion(s.normalize('NFKC'))
  // 空白（全角スペース含む）・句読点・括弧・ダッシュ・中黒・記号をすべて除去する
  const stripped = normalized.replace(/[\s\p{Z}\p{P}\p{S}]/gu, '')
  // 記号を除いた結果、先頭に残る ASCII 数字（列挙番号）を除去する
  return stripped.replace(/^[0-9]+/, '')
}

/** 定型見出しの一覧（正規化後の形で完全一致を判定する） */
export const BOILERPLATE_HEADINGS: ReadonlySet<string> = new Set([
  'はじめに',
  'まえがき',
  '序',
  '序文',
  '序言',
  '緒言',
  '前書き',
  '端書き',
  'おわりに',
  'あとがき',
  '後書き',
  '結び',
  'むすび',
  '参考文献',
  '引用文献',
  '文献',
  '文献一覧',
  '参考文献一覧',
  '主要参考文献',
  '索引',
  '人名索引',
  '事項索引',
  '凡例',
  '目次',
  '謝辞',
  '初出一覧',
  '執筆者紹介',
  '著者紹介',
  '著者略歴',
  '編者紹介',
  '図版一覧',
  '図表一覧',
  '年表',
  '略年表',
  '注',
  '註',
  '解説',
  '付録',
  '資料',
])

/** 見出しが定型見出し（完全一致）かどうか。著者名の有無は問わない */
export function isBoilerplateHeading(heading: string): boolean {
  return BOILERPLATE_HEADINGS.has(normalizeHeadingForBoilerplate(heading))
}
