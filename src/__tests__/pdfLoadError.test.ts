import { describe, it, expect } from 'vitest'
import { classifyPdfLoadError, EmptyPdfError, PDF_ERROR_REASONS } from '../pipeline/pdfLoadError'

const named = (name: string, message = '') => Object.assign(new Error(message), { name })

describe('classifyPdfLoadError', () => {
  it('pdf.js の InvalidPDFException は破損扱い', () => {
    expect(classifyPdfLoadError(named('InvalidPDFException', 'Invalid PDF structure.'))).toBe(PDF_ERROR_REASONS.invalid)
  })

  it('Error 以外のオブジェクト（name 付き）も判定する', () => {
    expect(classifyPdfLoadError({ name: 'InvalidPDFException', message: 'x' })).toBe(PDF_ERROR_REASONS.invalid)
  })

  it('ページ0枚は空PDF扱い', () => {
    expect(classifyPdfLoadError(new EmptyPdfError())).toBe(PDF_ERROR_REASONS.empty)
  })

  it('ファイル欠損（pdf.js / Rust の文字列エラー）', () => {
    expect(classifyPdfLoadError(named('MissingPDFException'))).toBe(PDF_ERROR_REASONS.missing)
    expect(classifyPdfLoadError('No such file or directory (os error 2)')).toBe(PDF_ERROR_REASONS.missing)
  })

  it('一時的・想定外のエラーは null（書籍エラーにしない）', () => {
    expect(classifyPdfLoadError(new Error('fetch failed: connection refused'))).toBeNull()
    expect(classifyPdfLoadError('Ollama error 500')).toBeNull()
    expect(classifyPdfLoadError(null)).toBeNull()
  })
})
