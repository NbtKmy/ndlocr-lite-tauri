/**
 * 目次PDFの読み込み失敗の分類（InboxView.processBook 用の純粋関数）
 *
 * 配信元のファイル不良やファイル欠損のように、再試行しても直らない失敗だけを「書籍エラー」として扱い、
 * その理由（利用者向けの説明文）を返す。Ollama 停止などの一時的な失敗や想定外のエラーは null を返し、
 * 呼び出し側は従来どおりログ表示のみにする（書籍のステータスは変えない）。
 */

/** PDFは読めたがページが1枚も無いときに投げる */
export class EmptyPdfError extends Error {
  constructor() {
    super('PDF has no pages')
    this.name = 'EmptyPdfError'
  }
}

export const PDF_ERROR_REASONS = {
  invalid:
    'PDFが破損しています（配信元のファイル不良の可能性）。配信元から取り直しても直らない場合は配信元に報告してください',
  empty: 'PDFにページがありません（配信元のファイル不良の可能性）',
  missing: 'PDFファイルが見つかりません（inbox から削除された可能性）。ISBN から取り込み直してください',
} as const

export function classifyPdfLoadError(e: unknown): string | null {
  const name = e instanceof Error ? e.name : (e as { name?: unknown } | null)?.name
  const message =
    e instanceof Error ? e.message : typeof e === 'string' ? e : String((e as { message?: unknown } | null)?.message ?? '')

  if (name === 'InvalidPDFException') return PDF_ERROR_REASONS.invalid
  if (name === 'EmptyPdfError') return PDF_ERROR_REASONS.empty
  if (name === 'MissingPDFException') return PDF_ERROR_REASONS.missing
  // read_file_bytes（Rust std::fs）のファイル欠損: "No such file or directory (os error 2)"
  if (/No such file or directory|os error 2\b/.test(message)) return PDF_ERROR_REASONS.missing
  return null
}
