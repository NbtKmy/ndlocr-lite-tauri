/**
 * 日本語OCRモデルのファイル名と入力形状の定義
 *
 * モデルは NDLOCR-Lite v2.0.0（国立国会図書館、CC BY 4.0）の ONNX を使用する。
 * ファイル名は上流の配布名（末尾 -261124 は公開日）をそのまま用い、
 * 旧モデルからの差し替え時に古いキャッシュを誤って参照しないようにしている。
 */

/** 使用している OCR モデルのバージョン（NDLOCR-Lite の版。books.jsonl の ocr_model_version に記録する） */
export const OCR_MODEL_VERSION = '2.0.0'

/** 日本語モデルのファイル名（model-loader / Tauri IPC ロードの双方から参照） */
export const JAPANESE_MODEL_FILES = {
  layout: 'deim-s-1024x1024-261124.onnx',
  recognition30: 'parseq-ndl-24x256-30-tiny-499epoch-261124.onnx',
  recognition50: 'parseq-ndl-24x384-50-tiny-278epoch-261124.onnx',
  recognition100: 'parseq-ndl-24x768-100-tiny-153epoch-261124.onnx',
} as const

/**
 * PARSeq（日本語）の入力高さ。v2 モデルは 24px（v1 は 16px）。
 * onnxruntime-web の InferenceSession は入力メタデータを公開していないため、
 * ここで一括して定義する。モデルを差し替える場合はこの値とファイル名を合わせて更新すること。
 */
export const JA_PARSEQ_INPUT_HEIGHT = 24

/** 日本語 PARSeq 各モデルの入力形状 [N, C, H, W] */
export const JA_REC_INPUT_SHAPES = {
  rec30: [1, 3, JA_PARSEQ_INPUT_HEIGHT, 256],
  rec50: [1, 3, JA_PARSEQ_INPUT_HEIGHT, 384],
  rec100: [1, 3, JA_PARSEQ_INPUT_HEIGHT, 768],
} as const satisfies Record<string, [number, number, number, number]>
