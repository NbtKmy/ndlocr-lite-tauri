/**
 * 文字認識モジュール（PARSeqモデル）
 * 参照実装: ndlkotenocr-worker/src/worker/text-recognizer.js
 */

import * as yaml from 'js-yaml'
import type * as OrtType from 'onnxruntime-web'
import { ort, createSession } from './onnx-config'
import type { TextRegion } from '../types/ocr'
import { JA_REC_INPUT_SHAPES } from './model-files'
import {
  decodeJapaneseLogits,
  meanConfidence,
  removeAsciiSpacesAroundJapanesePunctuation,
} from './parseq-decode'
import { readWithTateChuYoko } from './tate-chu-yoko'
import type { RawImage, TcyReadResult } from './tate-chu-yoko'

interface RecognizerConfig {
  inputShape: [number, number, number, number]
  charList: string[]
  maxLength: number
  /** 正規化: 'symmetric' = [-1,1] (日本語), 'custom' = 欧米諸語用 mean/std */
  normalization: 'symmetric' | 'custom'
  /** custom normalization の mean/std (欧米諸語用) */
  mean?: [number, number, number]
  std?: [number, number, number]
}

interface RecognitionResult {
  text: string
  confidence: number
}

/** Module-level cache: fetch NDLMoji.yaml only once per worker */
let cachedYamlConfig: Record<string, unknown> | null = null
let configLoadPromise: Promise<Record<string, unknown> | null> | null = null

async function loadSharedConfig(): Promise<Record<string, unknown> | null> {
  if (cachedYamlConfig) return cachedYamlConfig
  if (configLoadPromise) return configLoadPromise

  configLoadPromise = (async () => {
    try {
      const response = await fetch('/config/NDLmoji.yaml')
      if (!response.ok) throw new Error(`Failed to load config: ${response.statusText}`)
      const yamlText = await response.text()
      cachedYamlConfig = yaml.load(yamlText) as Record<string, unknown>
      console.log('NDLMoji.yaml loaded and cached')
      return cachedYamlConfig
    } catch (error) {
      console.warn(`Failed to load config: ${(error as Error).message}`)
      configLoadPromise = null // allow retry on failure
      return null
    }
  })()

  return configLoadPromise
}

export class TextRecognizer {
  private session: OrtType.InferenceSession | null = null
  private initialized = false
  private config: RecognizerConfig

  private isEuropean: boolean

  constructor(inputShape?: [number, number, number, number], european = false) {
    this.isEuropean = european
    this.config = {
      inputShape: inputShape ?? (european ? [1, 3, 32, 128] : [...JA_REC_INPUT_SHAPES.rec50]),
      charList: [],
      maxLength: 25,
      normalization: european ? 'custom' : 'symmetric',
      mean: european ? [0.694, 0.695, 0.693] : undefined,
      std: european ? [0.299, 0.296, 0.301] : undefined,
    }
  }

  async initialize(modelData: ArrayBuffer): Promise<void> {
    if (this.initialized) return

    try {
      await this.loadConfig()
      this.session = await createSession(modelData)
      this.initialized = true
      console.log('Text recognizer initialized successfully')
    } catch (error) {
      console.error('Failed to initialize text recognizer:', error)
      throw error
    }
  }

  private async loadConfig(): Promise<void> {
    if (this.isEuropean) {
      // 欧米諸語: OnnxTR PARSeq multilingual の固定語彙（195文字）
      const EUROPEAN_VOCAB = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~°£€¥¢฿àâéèêëîïôùûüçÀÂÉÈÊËÎÏÔÙÛÜÇáãíóõúÁÃÍÓÕÚñÑ¡¿äößÄÖẞčďěňřšťůýžČĎĚŇŘŠŤŮÝŽąćęłńśźżĄĆĘŁŃŚŹŻìòÌÒæøåÆØÅ§'
      this.config.charList = EUROPEAN_VOCAB.split('')
      this.config.maxLength = 32
      console.log(`European character list loaded: ${this.config.charList.length} characters`)
      return
    }

    // 日本語: NDLMoji.yaml から文字セットを読み込み
    const yamlConfig = await loadSharedConfig()
    if (!yamlConfig) return

    if (yamlConfig?.text_recognition) {
      const textConfig = yamlConfig.text_recognition as Record<string, unknown>
      if (textConfig.max_length) this.config.maxLength = textConfig.max_length as number
    }

    if ((yamlConfig?.model as Record<string, unknown>)?.charset_train) {
      const charsetTrain = (yamlConfig.model as Record<string, unknown>).charset_train as string
      this.config.charList = charsetTrain.split('')
      console.log(`Character list loaded: ${this.config.charList.length} characters`)
    }
  }

  async recognize(imageData: ImageData, region: TextRegion): Promise<RecognitionResult> {
    const cropped = TextRecognizer.cropImageData(imageData, region)
    return this.recognizeCropped(cropped)
  }

  async recognizeCropped(croppedImageData: ImageData): Promise<RecognitionResult> {
    return this.recognizeLine(croppedImageData)
  }

  /**
   * 1行分の認識。
   * 日本語モデルでは縦書き行（h > w）に常に縦中横の再認識を行う（採用は再認識の方が長い場合のみ）。
   * 欧米諸語モデルには縦中横の処理はない。
   */
  async recognizeLine(img: RawImage): Promise<RecognitionResult> {
    if (!this.initialized || !this.session) {
      throw new Error('Text recognizer not initialized')
    }

    try {
      if (this.isEuropean) {
        const inputTensor = this.preprocess(img, true)
        const output = await this.session.run({ [this.session.inputNames[0]]: inputTensor })
        return this.decodeOutput(output)
      }

      const read: TcyReadResult = await readWithTateChuYoko(img, {
        readWithConfidence: (i, rotate) => this.readWithConfidence(i, rotate),
      })
      return {
        text: removeAsciiSpacesAroundJapanesePunctuation(read.text).trim(),
        confidence: meanConfidence(read.confidences),
      }
    } catch (error) {
      console.error('Text recognition failed:', error)
      return { text: '', confidence: 0.0 }
    }
  }

  /**
   * 日本語モデルの読み取り（後処理前の生テキストと文字ごとの信頼度）。
   * rotate=false のときは縦長画像でも回転せずに入力サイズへリサイズする（縦中横ブロック用）。
   */
  async readWithConfidence(img: RawImage, rotate: boolean): Promise<TcyReadResult> {
    if (!this.session) throw new Error('Text recognizer not initialized')
    if (img.width === 0 || img.height === 0) return { text: '', confidences: [] }
    const inputTensor = this.preprocess(img, rotate)
    const output = await this.session.run({ [this.session.inputNames[0]]: inputTensor })
    const outputName = this.session.outputNames[0]
    const out = output[outputName]
    const [, seqLength, vocabSize] = out.dims
    return decodeJapaneseLogits(out.data as Float32Array, seqLength, vocabSize, this.config.charList)
  }

  static cropImageData(imageData: ImageData, region: TextRegion): ImageData {
    const sourceCanvas = new OffscreenCanvas(imageData.width, imageData.height)
    const sourceCtx = sourceCanvas.getContext('2d')!
    sourceCtx.putImageData(imageData, 0, 0)

    const canvas = new OffscreenCanvas(region.width, region.height)
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(sourceCanvas, region.x, region.y, region.width, region.height, 0, 0, region.width, region.height)

    return ctx.getImageData(0, 0, region.width, region.height)
  }

  /** 複数領域を一括クロップ。sourceCanvas を1度だけ生成して使い回す（個別生成だと N × フルサイズ Canvas が同時に乗るためOOM） */
  static cropImageDataBatch(imageData: ImageData, regions: TextRegion[]): ImageData[] {
    const sourceCanvas = new OffscreenCanvas(imageData.width, imageData.height)
    const sourceCtx = sourceCanvas.getContext('2d')!
    sourceCtx.putImageData(imageData, 0, 0)

    return regions.map(region => {
      const canvas = new OffscreenCanvas(region.width, region.height)
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(sourceCanvas, region.x, region.y, region.width, region.height, 0, 0, region.width, region.height)
      return ctx.getImageData(0, 0, region.width, region.height)
    })
  }

  private preprocess(img: RawImage, rotate: boolean): OrtType.Tensor {
    const imageData = img instanceof ImageData
      ? img
      : new ImageData(new Uint8ClampedArray(img.data), img.width, img.height)
    const [, channels, height, width] = this.config.inputShape
    const imgWidth = imageData.width
    const imgHeight = imageData.height

    // 回転条件: 日本語は上流 v2 に合わせて h > w*0.8（正方形に近い行も回転して横書きとして読む）、
    // 欧米諸語は従来どおり h > w。回転は反時計回り90度
    const needRotate = rotate && (this.isEuropean ? imgHeight > imgWidth : imgHeight > imgWidth * 0.8)
    const canvas = new OffscreenCanvas(1, 1)
    const ctx = canvas.getContext('2d')!

    if (needRotate) {
      canvas.width = imgHeight
      canvas.height = imgWidth
      ctx.translate(canvas.width / 2, canvas.height / 2)
      ctx.rotate(-Math.PI / 2)
      ctx.translate(-canvas.height / 2, -canvas.width / 2)
    } else {
      canvas.width = imgWidth
      canvas.height = imgHeight
    }

    const tempCanvas = new OffscreenCanvas(imgWidth, imgHeight)
    const tempCtx = tempCanvas.getContext('2d')!
    tempCtx.putImageData(imageData, 0, 0)
    ctx.drawImage(tempCanvas, 0, 0)

    // モデル入力サイズにリサイズ
    const resizeCanvas = new OffscreenCanvas(width, height)
    const resizeCtx = resizeCanvas.getContext('2d')!
    resizeCtx.drawImage(canvas, 0, 0, width, height)

    const resized = resizeCtx.getImageData(0, 0, width, height)
    const { data } = resized

    // Float32Array: NCHW形式の正規化
    const tensorData = new Float32Array(channels * height * width)
    const { normalization, mean, std } = this.config
    // 日本語モデルは上流（PIL/OpenCV で RGB → [:, :, ::-1]）と同じく BGR 順でチャンネルを並べる。
    // 欧米諸語モデルは従来どおり RGB 順
    const bgr = !this.isEuropean
    for (let h = 0; h < height; h++) {
      for (let w = 0; w < width; w++) {
        const pixelOffset = (h * width + w) * 4
        for (let c = 0; c < channels; c++) {
          const src = bgr ? 2 - c : c
          const raw = data[pixelOffset + src]
          if (normalization === 'custom' && mean && std) {
            // 欧米諸語: (value - mean) / std
            tensorData[c * height * width + h * width + w] = (raw / 255.0 - mean[c]) / std[c]
          } else {
            // 日本語: x / 127.5 - 1（[-1, 1] の対称正規化）
            tensorData[c * height * width + h * width + w] = raw / 127.5 - 1.0
          }
        }
      }
    }

    return new ort.Tensor('float32', tensorData, this.config.inputShape)
  }

  /** 欧米諸語モデル専用のデコード（日本語モデルは readWithConfidence / decodeJapaneseLogits を使う） */
  private decodeOutput(
    outputs: Record<string, OrtType.Tensor>
  ): RecognitionResult {
    try {
      const outputName = this.session!.outputNames[0]
      const rawLogits = outputs[outputName].data as Float32Array
      const logits = Array.from(rawLogits).map((v) =>
        typeof v === 'bigint' ? Number(v) : v
      )

      const dims = outputs[outputName].dims
      const [, seqLength, vocabSize] = dims

      const resultClassIds: number[] = []
      const charConfidences: number[] = []

      if (this.isEuropean) {
        // 欧米諸語: OnnxTR PARSeq — vocab(0..194) + <eos>(195)
        const eosIndex = this.config.charList.length // = 195
        for (let i = 0; i < seqLength; i++) {
          const scores = logits.slice(i * vocabSize, (i + 1) * vocabSize)
          const maxScore = Math.max(...scores)
          const maxIndex = scores.indexOf(maxScore)

          if (maxIndex === eosIndex) break // <eos>

          let sumExp = 0
          for (let j = 0; j < vocabSize; j++) {
            sumExp += Math.exp(scores[j] - maxScore)
          }
          charConfidences.push(1.0 / sumExp)
          resultClassIds.push(maxIndex)
        }
      }

      // 連続重複を除去してテキスト生成
      const resultChars: string[] = []
      const filteredConfidences: number[] = []
      let prevId = -1
      for (let i = 0; i < resultClassIds.length; i++) {
        const id = resultClassIds[i]
        if (id !== prevId && id >= 0 && id < this.config.charList.length) {
          resultChars.push(this.config.charList[id])
          filteredConfidences.push(charConfidences[i])
          prevId = id
        }
      }

      // 全文字の平均信頼度（文字がない場合は0）
      const avgConfidence = filteredConfidences.length > 0
        ? filteredConfidences.reduce((a, b) => a + b, 0) / filteredConfidences.length
        : 0

      return {
        text: resultChars.join('').trim(),
        confidence: avgConfidence,
      }
    } catch (error) {
      console.error('Error decoding output:', error)
      return { text: '', confidence: 0.0 }
    }
  }

  dispose(): void {
    if (this.session) {
      this.session.release()
      this.session = null
    }
    this.initialized = false
  }
}
