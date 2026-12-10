/**
 * レイアウト検出の後処理（ORT 非依存の純粋関数）
 * 参照実装: ndlocr-lite v2.0.0 src/deim.py（postprocess / _suppress_overlapping_regions）
 */

/** 上流 ocr.py の既定値（--det-conf-threshold） */
export const DET_CONF_THRESHOLD = 0.25
/** 同一クラス内で「交差面積 / 小さい方の面積」がこの値以上なら小さい方を抑制する */
export const DET_OVERLAP_THRESHOLD = 0.9

export interface ClassBox {
  classIndex: number
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * 同一クラスで大きく重なる矩形のうち、小さい方を取り除く。
 * 面積の大きい順に走査し、既に残した同クラスの（より大きい）矩形との
 * 「交差面積 / 自分の面積」が threshold 以上なら抑制する。面積0の矩形は判定対象外（上流と同じくそのまま残る）。同面積の矩形同士も抑制されない。
 * 入力の順序は保たれる。
 */
export function suppressOverlappingRegions<T extends ClassBox>(
  detections: readonly T[],
  threshold = DET_OVERLAP_THRESHOLD
): T[] {
  if (threshold === 0) return [...detections]

  const areas = detections.map(
    (d) => Math.max(0, d.x2 - d.x1) * Math.max(0, d.y2 - d.y1)
  )
  const order = detections.map((_, i) => i).sort((a, b) => areas[b] - areas[a])
  const keptByClass = new Map<number, number[]>()
  const suppressed = new Set<number>()

  for (const index of order) {
    const d = detections[index]
    const area = areas[index]
    if (area <= 0) continue
    let kept = keptByClass.get(d.classIndex)
    if (!kept) {
      kept = []
      keptByClass.set(d.classIndex, kept)
    }
    let isSuppressed = false
    for (const otherIndex of kept) {
      if (areas[otherIndex] <= area) continue
      const o = detections[otherIndex]
      const intersection =
        Math.max(0, Math.min(d.x2, o.x2) - Math.max(d.x1, o.x1)) *
        Math.max(0, Math.min(d.y2, o.y2) - Math.max(d.y1, o.y1))
      if (intersection / area >= threshold) {
        isSuppressed = true
        break
      }
    }
    if (isSuppressed) suppressed.add(index)
    else kept.push(index)
  }

  return detections.filter((_, i) => !suppressed.has(i))
}

/** 上流 ocr.py の既定値（--det-iou-threshold）。クラスを区別しない IoU NMS のしきい値 */
export const DET_IOU_THRESHOLD = 0.2

export interface ScoredBox {
  x1: number
  y1: number
  x2: number
  y2: number
  score: number
}

function iou(a: ScoredBox, b: ScoredBox): number {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1))
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  const inter = ix * iy
  if (inter === 0) return 0
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1)
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1)
  return inter / (areaA + areaB - inter)
}

/**
 * クラスを区別しない IoU ベースの NMS（信頼度の高い順に採用し、IoU が threshold 以上の矩形を除く）。
 * 同じ位置に line_main と line_title など別クラスで二重に検出された行を1つにまとめるために使う。
 * 上流 v2 の deim.py は iou_threshold を保持するだけで後処理に使っていないが、
 * 本アプリは二重検出がそのまま二重のOCR結果になるため、従来どおり NMS を残している。
 * 入力の順序は保たれる。
 */
export function nmsByIou<T extends ScoredBox>(detections: readonly T[], threshold = DET_IOU_THRESHOLD): T[] {
  const order = detections.map((_, i) => i).sort((a, b) => detections[b].score - detections[a].score)
  const kept: number[] = []
  for (const index of order) {
    if (kept.every((k) => iou(detections[k], detections[index]) < threshold)) kept.push(index)
  }
  const keepSet = new Set(kept)
  return detections.filter((_, i) => keepSet.has(i))
}
