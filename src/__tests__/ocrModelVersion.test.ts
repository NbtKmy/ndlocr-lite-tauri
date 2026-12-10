import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../pipeline/api', () => ({
  pipeline: {
    readStage: vi.fn(),
  },
}))

import { pipeline } from '../pipeline/api'
import {
  buildOcrMeta,
  readOcrModelVersion,
  resolveOcrModelVersion,
  LEGACY_OCR_MODEL_VERSION,
} from '../output/writer'
import { OCR_MODEL_VERSION } from '../worker/model-files'

const readStage = vi.mocked(pipeline.readStage)

describe('ocr_model_version の解決', () => {
  beforeEach(() => readStage.mockReset())

  it('buildOcrMeta は現行モデルの版と日時を記録する', () => {
    const meta = buildOcrMeta(new Date('2026-12-10T00:00:00Z'))
    expect(meta).toEqual({ ocr_model_version: OCR_MODEL_VERSION, ocr_at: '2026-12-10T00:00:00.000Z' })
    expect(OCR_MODEL_VERSION).toBe('2.0.0')
  })

  it('ocr_meta.json の版をそのまま返す', () => {
    expect(resolveOcrModelVersion({ ocr_model_version: '2.0.0', ocr_at: 'x' })).toBe('2.0.0')
  })

  it('内容が不正なら 1.0.0', () => {
    expect(resolveOcrModelVersion(null)).toBe(LEGACY_OCR_MODEL_VERSION)
    expect(resolveOcrModelVersion({})).toBe('1.0.0')
    expect(resolveOcrModelVersion({ ocr_model_version: '' })).toBe('1.0.0')
    expect(resolveOcrModelVersion([1, 2])).toBe('1.0.0')
  })

  it('ocr_meta.json が無い（v0.20.0 より前に OCR した）書籍は 1.0.0', async () => {
    readStage.mockRejectedValueOnce(new Error('No such file or directory'))
    await expect(readOcrModelVersion('book1')).resolves.toBe('1.0.0')
    expect(readStage).toHaveBeenCalledWith('book1', 'ocr_meta')
  })

  it('ocr_meta.json があればその版', async () => {
    readStage.mockResolvedValueOnce({ ocr_model_version: '2.0.0', ocr_at: 'x' })
    await expect(readOcrModelVersion('book2')).resolves.toBe('2.0.0')
  })
})
