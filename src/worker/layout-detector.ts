/**
 * レイアウト検出モジュール（DEIMv2モデル）
 * 参照実装: ndlocr-lite v2.0.0 src/deim.py
 *
 * DEIMモデルの入出力:
 *   入力[0]: 画像テンソル [1, 3, H, W] (ImageNet正規化)
 *   入力[1]: im_shape [[H, W]] (int64)
 *   出力[0]: class_ids (1-indexed)
 *   出力[1]: bboxes [N, 4] (x1,y1,x2,y2 in input pixel space)
 *   出力[2]: scores
 *   出力[3]: char_counts (1.0/2.0/3.0 のカテゴリ、省略時は100.0)
 */

import type * as OrtType from 'onnxruntime-web'
import { ort, createSession } from './onnx-config'
import type { TextRegion, PageBlock, LayoutDetectionResult } from '../types/ocr'
import { DET_CONF_THRESHOLD, nmsByIou, suppressOverlappingRegions } from './layout-postprocess'
import type { ClassBox } from './layout-postprocess'

// ndl.yaml の line クラスID (0-indexed, class_index = label - 1)
const LINE_CLASS_IDS = new Set([1, 2, 3, 4, 5, 16]) // line_main, line_caption, line_ad, line_note, line_note_tochu, line_title
const BLOCK_CLASS_ID = 0 // text_block (段・カラム境界)

interface PreprocessResult {
  tensor: OrtType.Tensor
  metadata: {
    originalWidth: number
    originalHeight: number
    maxWH: number
    inputWidth: number
    inputHeight: number
  }
}

export class LayoutDetector {
  private session: OrtType.InferenceSession | null = null
  // deim-s-1024x1024-261124.onnx の実際の入力サイズ（ファイル名は 1024 だが実体は 800x800）
  private inputSize = { width: 800, height: 800 }
  private initialized = false

  async initialize(modelData: ArrayBuffer): Promise<void> {
    if (this.initialized) return

    try {
      this.session = await createSession(modelData)
      this.initialized = true
      console.log(`Layout detector initialized: input ${this.inputSize.width}×${this.inputSize.height}`)
    } catch (error) {
      console.error('Failed to initialize layout detector:', error)
      throw error
    }
  }

  async detect(
    imageData: ImageData,
    onProgress?: (progress: number) => void
  ): Promise<LayoutDetectionResult> {
    if (!this.initialized || !this.session) {
      throw new Error('Layout detector not initialized')
    }

    if (onProgress) onProgress(0.1)
    const { tensor, metadata } = await this.preprocessImage(imageData)

    if (onProgress) onProgress(0.5)

    // DEIMモデルは2入力: 画像テンソル + im_shape
    const inputNames = this.session.inputNames
    const inputs: Record<string, OrtType.Tensor> = {
      [inputNames[0]]: tensor,
    }
    if (inputNames.length > 1) {
      inputs[inputNames[1]] = new ort.Tensor(
        'int64',
        BigInt64Array.from([BigInt(this.inputSize.height), BigInt(this.inputSize.width)]),
        [1, 2]
      )
    }

    const output = await this.session.run(inputs)

    if (onProgress) onProgress(0.8)
    const { lines, blocks } = this.postprocessOutput(output, metadata)

    if (onProgress) onProgress(1.0)
    console.log(`[LayoutDetector] ${lines.length} line regions, ${blocks.length} text blocks detected`)
    return { lines, blocks }
  }

  private async preprocessImage(imageData: ImageData): Promise<PreprocessResult> {
    return new Promise((resolve, reject) => {
      try {
        const originalSize = { width: imageData.width, height: imageData.height }
        const maxWH = Math.max(originalSize.width, originalSize.height)

        // 元画像をOffscreenCanvasに描画
        const imageCanvas = new OffscreenCanvas(imageData.width, imageData.height)
        const imageCtx = imageCanvas.getContext('2d')!
        imageCtx.putImageData(imageData, 0, 0)

        // 正方形パディング付きでモデル入力サイズに直接リサイズ（中間大キャンバス不要）
        // paddingCanvas(maxWH×maxWH) → finalCanvas(800×800) の2ステップを1ステップに統合
        const scale = this.inputSize.width / maxWH
        const canvas = new OffscreenCanvas(this.inputSize.width, this.inputSize.height)
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = 'rgb(0, 0, 0)'
        ctx.fillRect(0, 0, this.inputSize.width, this.inputSize.height)
        ctx.drawImage(
          imageCanvas, 0, 0, imageData.width, imageData.height,
          0, 0, Math.round(imageData.width * scale), Math.round(imageData.height * scale)
        )

        const resizedImageData = ctx.getImageData(0, 0, this.inputSize.width, this.inputSize.height)
        const { data } = resizedImageData

        // NCHW形式 + ImageNet正規化
        const tensorData = new Float32Array(1 * 3 * this.inputSize.height * this.inputSize.width)
        const mean = [123.675, 116.28, 103.53]
        const std = [58.395, 57.12, 57.375]

        for (let h = 0; h < this.inputSize.height; h++) {
          for (let w = 0; w < this.inputSize.width; w++) {
            const pixelOffset = (h * this.inputSize.width + w) * 4
            for (let c = 0; c < 3; c++) {
              const tensorIdx =
                c * this.inputSize.height * this.inputSize.width +
                h * this.inputSize.width +
                w
              tensorData[tensorIdx] = (data[pixelOffset + c] - mean[c]) / std[c]
            }
          }
        }

        const inputTensor = new ort.Tensor('float32', tensorData, [
          1,
          3,
          this.inputSize.height,
          this.inputSize.width,
        ])

        resolve({
          tensor: inputTensor,
          metadata: {
            originalWidth: originalSize.width,
            originalHeight: originalSize.height,
            maxWH,
            inputWidth: this.inputSize.width,
            inputHeight: this.inputSize.height,
          },
        })
      } catch (error) {
        reject(error)
      }
    })
  }

  private postprocessOutput(
    output: Record<string, OrtType.Tensor>,
    metadata: PreprocessResult['metadata']
  ): { lines: TextRegion[], blocks: PageBlock[] } {
    const lineDetections: TextRegion[] = []
    const blockDetections: PageBlock[] = []

    try {
      const outputNames = this.session!.outputNames

      // DEIMモデルは4出力: class_ids, bboxes, scores, char_counts
      const classIdsRaw = output[outputNames[0]].data
      const bboxesData = output[outputNames[1]].data as Float32Array
      const scoresData = output[outputNames[2]].data as Float32Array
      const charCountsData = outputNames.length > 3
        ? (output[outputNames[3]].data as Float32Array)
        : null

      const numDetections = scoresData.length

      // deim.py と同じスケール計算:
      // bboxes は [0, inputSize] 範囲 → [0, maxWH] に変換
      const scaleX = metadata.maxWH / this.inputSize.width
      const scaleY = metadata.maxWH / this.inputSize.height

      // 1. 信頼度で絞り込み、maxWH 空間の整数座標（0 方向への切り捨て）に変換して [0, maxWH] にクリップ
      const maxWH = metadata.maxWH
      const clip = (v: number) => Math.min(maxWH, Math.max(0, v))
      const candidates: Array<ClassBox & { score: number; charCount: number }> = []
      for (let i = 0; i < numDetections; i++) {
        const score = scoresData[i]
        if (score <= DET_CONF_THRESHOLD) continue
        candidates.push({
          // class_ids は 1-indexed → 0-indexed に変換
          classIndex: Number(classIdsRaw[i]) - 1,
          x1: clip(Math.trunc(bboxesData[i * 4 + 0] * scaleX)),
          y1: clip(Math.trunc(bboxesData[i * 4 + 1] * scaleY)),
          x2: clip(Math.trunc(bboxesData[i * 4 + 2] * scaleX)),
          y2: clip(Math.trunc(bboxesData[i * 4 + 3] * scaleY)),
          score,
          charCount: charCountsData ? charCountsData[i] : 100,
        })
      }

      // 2. 同一クラスで大きく重なる矩形は小さい方を抑制（上流 v2 の _suppress_overlapping_regions）
      const suppressed = suppressOverlappingRegions(candidates)

      // 3. 行（line_*）はクラスを区別しない IoU NMS（しきい値 0.2）で二重検出をまとめる。
      //    上流 v2 は iou_threshold を後処理で使っていないが、line_main / line_title が同位置に
      //    二重検出されるとOCR結果が重複するため、従来どおり NMS を残している（text_block は対象外）。
      const lineCandidates = suppressed.filter((c) => LINE_CLASS_IDS.has(c.classIndex))
      const keptLines = new Set(nmsByIou(lineCandidates))
      const kept = suppressed.filter((c) => !LINE_CLASS_IDS.has(c.classIndex) || keptLines.has(c))

      // 4. 画像座標系へ変換して line / block に振り分け
      for (const c of kept) {
        const { classIndex, score } = c
        if (classIndex === BLOCK_CLASS_ID) {
          // text_block: 段・カラム境界として収集（高さ拡張なし）
          const finalX1 = Math.max(0, c.x1)
          const finalY1 = Math.max(0, c.y1)
          const finalX2 = Math.min(metadata.originalWidth, c.x2)
          const finalY2 = Math.min(metadata.originalHeight, c.y2)
          const width = finalX2 - finalX1
          const height = finalY2 - finalY1
          if (width >= 10 && height >= 10) {
            blockDetections.push({ x: finalX1, y: finalY1, width, height })
          }
        } else if (LINE_CLASS_IDS.has(classIndex)) {
          // ライン: バウンディングボックスを上下2%拡張
          const boxHeight = c.y2 - c.y1
          const deltaH = boxHeight * 0.02
          const finalX1 = Math.max(0, c.x1)
          const finalY1 = Math.max(0, Math.round(c.y1 - deltaH))
          const finalX2 = Math.min(metadata.originalWidth, c.x2)
          const finalY2 = Math.min(metadata.originalHeight, Math.round(c.y2 + deltaH))
          const width = finalX2 - finalX1
          const height = finalY2 - finalY1
          if (width >= 10 && height >= 10) {
            lineDetections.push({
              x: finalX1, y: finalY1, width, height,
              confidence: score, classId: classIndex, charCountCategory: c.charCount,
            })
          }
        }
      }

      return { lines: lineDetections, blocks: blockDetections }
    } catch (error) {
      console.error('Error in postprocessing:', error)
      return { lines: [], blocks: [] }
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
