/**
 * 縦中横（tate-chu-yoko）対応の認識ラッパー
 * 参照実装: ndlocr-lite v2.0.0 src/tcy_wrapper.py（TateChuYokoWrapper）
 *
 * 縦書き行の中に埋め込まれた横組みの文字列（例: 「平成30年」の「30」）は、
 * 行全体を90度回転して認識すると読み取れないことがある。縦長の行画像を
 * 縦方向の投影でブロックに分割し、横方向に複数の成分を持つブロックだけを
 * 回転せずに認識し直す。
 *
 * ORT に依存する部分は TcyLineReader として注入するため、
 * ブロック分割・成分数カウント・採否判定は純粋関数としてテスト可能。
 */

/** RGBA の画像（ImageData と構造的に互換。Node のテストでも扱えるよう独自定義） */
export interface RawImage {
  width: number
  height: number
  data: Uint8ClampedArray
}

export interface TcyParams {
  /** 行の幅（px）がこれ未満なら縦中横判定をしない */
  minLineWidth: number
  /** 行の幅の上限（px）。現状の判定では未使用だが上流の既定値として保持 */
  maxLineWidth: number
  /** 判定時にブロックの上下へ足す余白（ブロック高さに対する比） */
  detMarginRatio: number
  /** 再認識時にブロックの上下へ足す余白（ブロック高さに対する比） */
  ocrMarginRatio: number
  /** 縦中横とみなすのに必要な横方向の成分数 */
  minComponents: number
  /** 縦中横ブロックの高さ / 行幅 の上限 */
  maxAspectRatio: number
  /** 近接するブロックを統合する間隔（px） */
  segMinGap: number
  /** 横方向インク判定の閾値（列ごとのインク量最大値に対する比） */
  inkThresholdRatio: number
}

/** 上流 tcy_wrapper.py と同じ既定値 */
export const DEFAULT_TCY_PARAMS: TcyParams = {
  minLineWidth: 30,
  maxLineWidth: 80,
  detMarginRatio: 0.1,
  ocrMarginRatio: 0.5,
  minComponents: 2,
  maxAspectRatio: 0.75,
  segMinGap: 5,
  inkThresholdRatio: 0.1,
}

export interface TcyReadResult {
  text: string
  confidences: number[]
}

/** 認識器の読み取り口。rotate=false のときは回転せずに入力サイズへリサイズして認識する */
export interface TcyLineReader {
  readWithConfidence(img: RawImage, rotate: boolean): Promise<TcyReadResult>
}

/** RGBA → グレースケール（np.mean(axis=2).astype(uint8) と同じく RGB 平均の切り捨て。α は無視） */
export function toGray(img: RawImage): Uint8Array {
  const n = img.width * img.height
  const gray = new Uint8Array(n)
  const d = img.data
  for (let i = 0; i < n; i++) {
    const o = i * 4
    gray[i] = Math.floor((d[o] + d[o + 1] + d[o + 2]) / 3)
  }
  return gray
}

/** 平均輝度（切り捨て）を閾値とした二値化（true = インク画素）。 */
function binarize(gray: Uint8Array): Uint8Array {
  let sum = 0
  for (let i = 0; i < gray.length; i++) sum += gray[i]
  const threshold = gray.length === 0 ? 0 : Math.floor(sum / gray.length)
  const bin = new Uint8Array(gray.length)
  for (let i = 0; i < gray.length; i++) bin[i] = gray[i] < threshold ? 1 : 0
  return bin
}

/**
 * 縦方向（行ごと）のインク投影でブロック [start, end) に分割し、
 * ブロック間の隙間が segMinGap 未満のものは統合する。
 */
export function segmentBlocks(img: RawImage, segMinGap: number): Array<[number, number]> {
  const { width, height } = img
  const bin = binarize(toGray(img))
  const blocks: Array<[number, number]> = []
  let inBlock = false
  let start = 0
  for (let y = 0; y < height; y++) {
    let ink = 0
    const row = y * width
    for (let x = 0; x < width; x++) ink += bin[row + x]
    const isInk = ink > 0
    if (isInk && !inBlock) {
      start = y
      inBlock = true
    } else if (!isInk && inBlock) {
      blocks.push([start, y])
      inBlock = false
    }
  }
  if (inBlock) blocks.push([start, height])

  const merged: Array<[number, number]> = []
  for (const b of blocks) {
    const last = merged[merged.length - 1]
    if (last && b[0] - last[1] < segMinGap) {
      last[1] = b[1]
    } else {
      merged.push([b[0], b[1]])
    }
  }
  return merged
}

/** 横方向（列ごと）のインク投影から、連続するインク列の塊（成分）の数を数える */
export function countHorizontalComponents(img: RawImage, inkThresholdRatio: number): number {
  const { width, height } = img
  const bin = binarize(toGray(img))
  const colSum = new Int32Array(width)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) colSum[x] += bin[row + x]
  }
  let max = 0
  for (let x = 0; x < width; x++) if (colSum[x] > max) max = colSum[x]
  if (max === 0) return 0
  const inkThreshold = max * inkThresholdRatio
  let components = 0
  let inComponent = false
  for (let x = 0; x < width; x++) {
    const v = colSum[x] > inkThreshold
    if (v && !inComponent) {
      components++
      inComponent = true
    } else if (!v) {
      inComponent = false
    }
  }
  return components
}

/** 行範囲 [y0, y1) を切り出す（新しいバッファにコピー） */
export function cropRows(img: RawImage, y0: number, y1: number): RawImage {
  const rowBytes = img.width * 4
  return {
    width: img.width,
    height: Math.max(0, y1 - y0),
    data: img.data.slice(y0 * rowBytes, y1 * rowBytes),
  }
}

/**
 * 各ブロックが縦中横かを判定する。
 * ブロックの上下に detMarginRatio 分の余白を足した画像で横方向の成分数を数え、
 * ブロック高さが segMinGap 以上・成分数が minComponents 以上・高さが行幅 × maxAspectRatio 以下なら縦中横。
 */
export function detectTcyFlags(
  img: RawImage,
  blocks: ReadonlyArray<[number, number]>,
  params: TcyParams
): boolean[] {
  const { width: w, height: h } = img
  return blocks.map(([yStart, yEnd]) => {
    const blockHeight = yEnd - yStart
    const margin = Math.max(2, Math.floor(blockHeight * params.detMarginRatio))
    const y0 = Math.max(0, yStart - margin)
    const y1 = Math.min(h, yEnd + margin)
    const blockImg = cropRows(img, y0, y1)
    return (
      blockHeight >= params.segMinGap &&
      countHorizontalComponents(blockImg, params.inkThresholdRatio) >= params.minComponents &&
      blockHeight <= w * params.maxAspectRatio
    )
  })
}

/**
 * 縦書き行（高さ > 幅）の認識。通常認識の結果と、縦中横ブロックを個別に再認識して
 * 繋ぎ直した結果を比べ、文字数が多い方を採用する。
 */
export async function detectAndFixTateChuYoko(
  img: RawImage,
  reader: TcyLineReader,
  params: TcyParams = DEFAULT_TCY_PARAMS
): Promise<TcyReadResult> {
  const { width: w, height: h } = img
  const full = await reader.readWithConfidence(img, true)
  if (!full.text) return full

  const blocks = segmentBlocks(img, params.segMinGap)
  if (blocks.length === 0 || w < params.minLineWidth) return full

  const flags = detectTcyFlags(img, blocks, params)
  if (!flags.some(Boolean)) return full

  const texts: string[] = []
  const confidences: number[] = []
  const n = blocks.length
  let i = 0
  while (i < n) {
    if (flags[i]) {
      const [yStart, yEnd] = blocks[i]
      const blockHeight = yEnd - yStart
      const margin = Math.max(5, Math.floor(blockHeight * params.ocrMarginRatio))
      const blockImg = cropRows(img, Math.max(0, yStart - margin), Math.min(h, yEnd + margin))
      const r = await reader.readWithConfidence(blockImg, false)
      texts.push(r.text)
      confidences.push(...r.confidences)
      i++
    } else {
      const groupStart = i
      while (i < n && !flags[i]) i++
      // 直前が縦中横ブロックなら、その終端から切り出して通常ブロック間の余白を含める
      const cropY0 = groupStart > 0 && flags[groupStart - 1] ? blocks[groupStart - 1][1] : blocks[groupStart][0]
      // 直後が縦中横ブロックなら、その始端までを切り出す
      const cropY1 = i < n && flags[i] ? blocks[i][0] : blocks[i - 1][1]
      const groupImg = cropRows(img, cropY0, cropY1)
      if (groupImg.height > 0 && groupImg.width > 0) {
        const r = await reader.readWithConfidence(groupImg, true)
        texts.push(r.text)
        confidences.push(...r.confidences)
      }
    }
  }

  const blockText = texts.join('')
  if (Array.from(blockText).length > Array.from(full.text).length) {
    return { text: blockText, confidences }
  }
  return full
}

/**
 * 縦中横対応の読み取り。縦長（h > w）の行のみ縦中横判定を行い、横長の行は通常認識。
 */
export async function readWithTateChuYoko(
  img: RawImage,
  reader: TcyLineReader,
  params: TcyParams = DEFAULT_TCY_PARAMS
): Promise<TcyReadResult> {
  if (img.width === 0 || img.height === 0) return { text: '', confidences: [] }
  if (img.height > img.width) {
    return detectAndFixTateChuYoko(img, reader, params)
  }
  return reader.readWithConfidence(img, true)
}
