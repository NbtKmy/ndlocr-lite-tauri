/**
 * PARSeq（日本語・NDL モデル）出力のデコードと後処理（ORT 非依存の純粋関数）
 * 参照実装: ndlocr-lite v2.0.0 src/parseq.py / src/tcy_wrapper.py
 */

export interface DecodedLine {
  text: string
  /** 各文字の信頼度（softmax 最大確率）。text の文字数と一致する */
  confidences: number[]
}

/**
 * NDL PARSeq の出力ロジット [seqLength, vocabSize] をデコードする。
 * - 各位置で argmax を取り、インデックス 0（<eos>）が現れた位置で打ち切る
 * - インデックス i（1以上）は charList[i - 1] に対応する
 * - PARSeq は自己回帰で 1 位置 1 文字を出力するため、連続する同一文字も有効な文字として残す
 *   （CTC ではないので重複除去はしない）
 */
export function decodeJapaneseLogits(
  logits: ArrayLike<number>,
  seqLength: number,
  vocabSize: number,
  charList: readonly string[]
): DecodedLine {
  const chars: string[] = []
  const confidences: number[] = []
  for (let pos = 0; pos < seqLength; pos++) {
    const base = pos * vocabSize
    let maxScore = -Infinity
    let maxIndex = 0
    for (let j = 0; j < vocabSize; j++) {
      const v = logits[base + j]
      if (v > maxScore) {
        maxScore = v
        maxIndex = j
      }
    }
    if (maxIndex === 0) break // <eos>
    let sumExp = 0
    for (let j = 0; j < vocabSize; j++) {
      sumExp += Math.exp(logits[base + j] - maxScore)
    }
    chars.push(charList[maxIndex - 1] ?? '')
    confidences.push(1.0 / sumExp)
  }
  return { text: chars.join(''), confidences }
}

/** 「、」「。」の前後にある ASCII スペースを除去する（parseq.py _remove_ascii_spaces_around_japanese_punctuation） */
export function removeAsciiSpacesAroundJapanesePunctuation(text: string): string {
  for (const punctuation of ['、', '。']) {
    text = text.split(` ${punctuation}`).join(punctuation)
    text = text.split(`${punctuation} `).join(punctuation)
  }
  return text
}

/** 信頼度配列の平均（空なら 0） */
export function meanConfidence(confidences: readonly number[]): number {
  if (confidences.length === 0) return 0
  let sum = 0
  for (const c of confidences) sum += c
  return sum / confidences.length
}
