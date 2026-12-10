/**
 * カスケード文字認識の制御ロジック（ORT 非依存）
 * 参照実装: ndlocr-lite v2.0.0 src/ocr.py process_cascade
 *
 * 1. DEIM が出力した文字数カテゴリ（3 → 30文字モデル / 2 → 50文字モデル / それ以外 → 100文字モデル）で開始モデルを選ぶ
 * 2. 30文字モデルの結果が 25 文字以上なら 50 文字モデルで、50文字モデルの結果が 45 文字以上なら 100 文字モデルで再認識する
 * 3. 100文字モデルの結果が 98 文字以上かつ横長（h < w）の行は、画像を左右半分に分けて
 *    それぞれ 100 文字モデルで認識し、結果を連結する
 */

import type { RawImage } from './tate-chu-yoko'

export type RecTier = 30 | 50 | 100

/** 30文字モデルの結果がこの文字数以上なら 50 文字モデルへ繰り上げる */
export const ESCALATE_30_TO_50_MIN_LENGTH = 25
/** 50文字モデルの結果がこの文字数以上なら 100 文字モデルへ繰り上げる */
export const ESCALATE_50_TO_100_MIN_LENGTH = 45
/** 100文字モデルの結果がこの文字数以上（かつ横長）なら左右に分割して再認識する */
export const SPLIT_MIN_LENGTH = 98

export interface CascadeResult {
  text: string
  confidence: number
}

/** 各階層の認識を行う関数（text の長さはコードポイント数ではなく文字列長で判定する） */
export type TierReader = (img: RawImage) => Promise<CascadeResult>

export interface CascadeReaders {
  rec30?: TierReader
  rec50?: TierReader
  rec100: TierReader
}

/** 文字数カテゴリから開始階層を決める。singleModel（100文字モデルのみ）では常に 100 */
export function initialTier(charCountCategory: number | undefined, singleModel = false): RecTier {
  if (singleModel) return 100
  if (charCountCategory === 3) return 30
  if (charCountCategory === 2) return 50
  return 100
}

/** 認識結果の長さから、次の階層へ繰り上げるか（繰り上げ先を返す。不要なら null） */
export function escalateTier(tier: RecTier, textLength: number): RecTier | null {
  if (tier === 30 && textLength >= ESCALATE_30_TO_50_MIN_LENGTH) return 50
  if (tier === 50 && textLength >= ESCALATE_50_TO_100_MIN_LENGTH) return 100
  return null
}

/** 100文字モデルの結果を左右分割して再認識すべきか */
export function shouldSplitHorizontally(textLength: number, width: number, height: number): boolean {
  return textLength >= SPLIT_MIN_LENGTH && height < width
}

/** 画像を左右に分割する（左は width/2 の切り捨て、右は残り。上流の `shape[1]//2` と同じ） */
export function splitHalves(img: RawImage): [RawImage, RawImage] {
  const half = Math.floor(img.width / 2)
  const slice = (x0: number, x1: number): RawImage => {
    const w = x1 - x0
    const data = new Uint8ClampedArray(w * img.height * 4)
    for (let y = 0; y < img.height; y++) {
      const src = (y * img.width + x0) * 4
      data.set(img.data.subarray(src, src + w * 4), y * w * 4)
    }
    return { width: w, height: img.height, data }
  }
  return [slice(0, half), slice(half, img.width)]
}

/** 2つの認識結果を連結する。信頼度は文字数で重み付けした平均 */
export function concatResults(a: CascadeResult, b: CascadeResult): CascadeResult {
  const la = a.text.length
  const lb = b.text.length
  const total = la + lb
  return {
    text: a.text + b.text,
    confidence: total === 0 ? 0 : (a.confidence * la + b.confidence * lb) / total,
  }
}

/**
 * 1行分のカスケード認識。
 * readers に存在しない階層（モバイルの singleModel 等）は 100 文字モデルにフォールバックする。
 */
export async function recognizeWithCascade(
  img: RawImage,
  charCountCategory: number | undefined,
  readers: CascadeReaders,
  singleModel = false
): Promise<CascadeResult> {
  const pick = (tier: RecTier): { tier: RecTier; read: TierReader } => {
    if (tier === 30 && readers.rec30) return { tier, read: readers.rec30 }
    if (tier === 50 && readers.rec50) return { tier, read: readers.rec50 }
    return { tier: 100, read: readers.rec100 }
  }

  let current = pick(initialTier(charCountCategory, singleModel))
  let result = await current.read(img)
  while (current.tier !== 100) {
    const next = escalateTier(current.tier, result.text.length)
    if (next === null) return result
    current = pick(next)
    result = await current.read(img)
  }

  if (shouldSplitHorizontally(result.text.length, img.width, img.height)) {
    const [left, right] = splitHalves(img)
    const rl = await readers.rec100(left)
    const rr = await readers.rec100(right)
    return concatResults(rl, rr)
  }
  return result
}

/** recognizeLine を持つ認識器（TextRecognizer が該当） */
export interface LineRecognizer {
  recognizeLine(img: RawImage): Promise<CascadeResult>
}

/** 1行のカスケード認識（TextRecognizer 群を TierReader に包んで recognizeWithCascade を呼ぶ） */
export function recognizeLineWithRecognizers(
  img: RawImage,
  charCountCategory: number | undefined,
  recognizers: { rec30?: LineRecognizer | null; rec50?: LineRecognizer | null; rec100: LineRecognizer },
  singleModel = false
): Promise<CascadeResult> {
  const wrap = (r?: LineRecognizer | null): TierReader | undefined =>
    r ? (i) => r.recognizeLine(i) : undefined
  return recognizeWithCascade(
    img,
    charCountCategory,
    { rec30: wrap(recognizers.rec30), rec50: wrap(recognizers.rec50), rec100: wrap(recognizers.rec100)! },
    singleModel
  )
}
