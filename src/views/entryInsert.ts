/**
 * 目次エントリの挿入（EntryEditor の「＋ 追加 ▾」メニュー用の純粋関数）
 *
 * - 'above' / 'below': 選択行の上 / 下に挿入。階層（level）と元ページ（source_page_index）は選択行から引き継ぐ
 * - 'end': 末尾に追加（従来の動作）。source_page_index は表示中のページ（無ければ 0）
 *
 * 途中に挿入すると seq の大小と表示順がずれるため、挿入後は全行の seq を表示順に 1 から振り直す。
 * entries.jsonl は書籍単位で丸ごと置き換える（upsert）ので id（book_id:seq）が変わっても重複しない。
 */
import type { ReviewedEntry } from '../pipeline/types'

export type InsertPosition = 'above' | 'below' | 'end'

export function insertEntry(
  entries: ReviewedEntry[],
  position: InsertPosition,
  anchorSeq: number | null,
  filterPageIdx?: number
): { entries: ReviewedEntry[]; newSeq: number } {
  const anchorIdx = anchorSeq === null ? -1 : entries.findIndex(e => e.seq === anchorSeq)
  const anchor = anchorIdx >= 0 ? entries[anchorIdx] : null

  // 選択行が無い（または見つからない）場合は末尾に追加する
  const effective: InsertPosition = position !== 'end' && !anchor ? 'end' : position
  const insertAt =
    effective === 'above' ? anchorIdx : effective === 'below' ? anchorIdx + 1 : entries.length

  const newEntry: ReviewedEntry = {
    seq: 0, // 下で振り直す
    level: effective !== 'end' && anchor ? anchor.level : 2,
    heading_text: '',
    page_number: null,
    contributor: null,
    raw_ocr_text: '',
    source_page_index: effective !== 'end' && anchor ? anchor.source_page_index : (filterPageIdx ?? 0),
    confidence: 1.0,
    reviewed: true,
    edited: true,
  }

  const inserted = [...entries.slice(0, insertAt), newEntry, ...entries.slice(insertAt)]
  const renumbered = inserted.map((e, i) => (e.seq === i + 1 ? e : { ...e, seq: i + 1 }))
  return { entries: renumbered, newSeq: insertAt + 1 }
}
