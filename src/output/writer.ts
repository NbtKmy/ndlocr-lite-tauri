/**
 * postgres投入用 JSONL の出力ライター
 * Tauri command (upsert_output_records) 経由でディスク書き込み。
 * book_id をキーに upsert するため、再承認・JSONL再出力を繰り返しても行が重複しない
 * （旧 append 版の writeBookRecord/writeEntryRecords は v0.19.0 で削除。approve() の
 * 再実行で books.jsonl / entries.jsonl に重複行ができていた問題への対処）
 */
import { pipeline } from '../pipeline/api'
import type { ReviewedEntry, OutputEntry, OutputBook } from '../pipeline/types'
import type { SruMetadata } from '../ai/sru-client'
import type { EmbedResult } from '../ai/embeddings'
import { loadOutputConfig } from '../utils/outputConfig'
import { applyCharacterInclusion } from '../utils/characterInclusion'
import { OCR_MODEL_VERSION } from '../worker/model-files'

const BOOKS_FILE = 'books.jsonl'
const ENTRIES_FILE = 'entries.jsonl'

/** ocr_meta.json が無い書籍（v0.20.0 より前に OCR した書籍）に記録する OCR モデルの版 */
export const LEGACY_OCR_MODEL_VERSION = '1.0.0'

/** work/{mmsId}/ocr_meta.json の内容。OCR 実行時（InboxView.processBook）に保存する */
export interface OcrMeta {
  ocr_model_version: string
  ocr_at: string
}

/** OCR 実行時に保存する ocr_meta.json の内容を組み立てる（現行モデルの版を記録） */
export function buildOcrMeta(now: Date = new Date()): OcrMeta {
  return { ocr_model_version: OCR_MODEL_VERSION, ocr_at: now.toISOString() }
}

/**
 * ocr_meta.json の内容から OCR モデルの版を取り出す。
 * 内容が無い・不正な場合は LEGACY_OCR_MODEL_VERSION（v0.20.0 より前の OCR は全て v1 のため）
 */
export function resolveOcrModelVersion(meta: unknown): string {
  if (meta && typeof meta === 'object') {
    const v = (meta as Record<string, unknown>).ocr_model_version
    if (typeof v === 'string' && v.trim() !== '') return v
  }
  return LEGACY_OCR_MODEL_VERSION
}

/**
 * 書籍の OCR モデルの版を ocr_meta.json から読む。
 * ファイルが無い（v0.20.0 より前に OCR した書籍）場合は '1.0.0'。再出力しても v2 で上書きしない
 */
export async function readOcrModelVersion(bookId: string): Promise<string> {
  try {
    return resolveOcrModelVersion(await pipeline.readStage<unknown>(bookId, 'ocr_meta'))
  } catch {
    return LEGACY_OCR_MODEL_VERSION
  }
}

function outputDir(): string | undefined {
  const dir = loadOutputConfig().outputDir
  return dir || undefined
}

export async function upsertBookRecord(
  sruMeta: SruMetadata,
  pageCount: number,
  llmModel: string,
  processedAt: string,
  bookEmbedding?: number[]
): Promise<void> {
  const ocrModelVersion = await readOcrModelVersion(sruMeta.mmsId)
  const record: OutputBook = {
    book_id: sruMeta.mmsId,
    source_pdf: sruMeta.tocPdfUrl,
    isbn: sruMeta.isbn,
    title_original: sruMeta.titleOriginal,
    title_romanized: sruMeta.titleRomanized,
    subtitle: sruMeta.subtitle,
    creator_original: sruMeta.creatorOriginal,
    creator_romanized: sruMeta.creatorRomanized,
    publisher: sruMeta.publisher,
    pub_place: sruMeta.pubPlace,
    pub_year: sruMeta.pubYear,
    subjects: sruMeta.subjects,
    classification: sruMeta.classification,
    toc_pdf_url: sruMeta.tocPdfUrl,
    call_number: sruMeta.callNumber,
    location: sruMeta.location,
    holding_library: sruMeta.holdingLibrary,
    holding_status: sruMeta.holdingStatus,
    source: sruMeta.source,
    page_count: pageCount,
    ocr_model_version: ocrModelVersion,
    llm_model: llmModel,
    embed_model: 'bge-m3',
    embed_dim: 1024,
    processed_at: processedAt,
    embedding: bookEmbedding,
  }
  await pipeline.upsertOutputRecords(BOOKS_FILE, sruMeta.mmsId, [record], outputDir())
}

/**
 * entries.jsonl の1レコード群を組み立てる。
 * 出力時に異体字包摂（旧字体・異体字 → 新字体）を適用し、heading_text / contributor を新字体にする。
 * 原文（review.json の内容）は heading_text_original / contributor_original に残す。
 * review.json / draft.json 自体は変更しない。raw_ocr_text は OCR 生テキストのまま。
 */
export function buildOutputEntries(
  bookId: string,
  entries: ReviewedEntry[],
  embedResults: EmbedResult[]
): OutputEntry[] {
  const embedMap = new Map(embedResults.map((e) => [e.seq, e.embedding]))
  return entries.map((entry) => ({
    ...entry,
    id: `${bookId}:${entry.seq}`,
    book_id: bookId,
    heading_text: applyCharacterInclusion(entry.heading_text),
    contributor: entry.contributor === null ? null : applyCharacterInclusion(entry.contributor),
    heading_text_original: entry.heading_text,
    contributor_original: entry.contributor,
    embedding: embedMap.get(entry.seq),
  }))
}

export async function upsertEntryRecords(
  bookId: string,
  entries: ReviewedEntry[],
  embedResults: EmbedResult[]
): Promise<void> {
  const records = buildOutputEntries(bookId, entries, embedResults)
  await pipeline.upsertOutputRecords(ENTRIES_FILE, bookId, records, outputDir())
}
