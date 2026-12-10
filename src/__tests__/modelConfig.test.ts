import { describe, it, expect, vi, afterEach } from 'vitest'
import { loadModelConfig, MODEL_CONFIG_STORAGE_KEY } from '../types/model-config'

function stubStorage(value: string | null) {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k === MODEL_CONFIG_STORAGE_KEY ? value : null),
    setItem: () => {},
  })
}

describe('loadModelConfig', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('旧バージョンが保存した tateChuYoko キーを含む設定も読める（キーは無視する）', () => {
    stubStorage(JSON.stringify({ mathEnabled: true, tateChuYoko: false }))
    expect(loadModelConfig()).toEqual({ mathEnabled: true })
  })

  it('保存が無ければ既定値', () => {
    stubStorage(null)
    expect(loadModelConfig()).toEqual({ mathEnabled: false })
  })
})
