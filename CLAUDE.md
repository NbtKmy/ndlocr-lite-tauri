# NDLOCR Lite for TOC

## 開発ルール（最重要・必ず遵守）

### 1. 実装前に必ずユーザーの承認を得ること

- 設計方針・修正案を説明した後、ユーザーの「はい」「お願いします」等の**明確な承認があるまで、コードを1行も書かない**
- 方針説明のメッセージ内でツールコール（Edit, Write等）を含めない（説明と実装を同時にやらない）
- 大きな変更（UI変更、動作フロー変更）は特に慎重に事前確認する

### 2. コミット時にバージョン番号を必ず5箇所更新すること

- `package.json` の `version` フィールド
- `src/components/layout/Header.tsx` のUIバッジ
- `src/utils/exportTEI.ts` のTEIメタデータ内 `version` 属性
- `src-tauri/tauri.conf.json` の `version` フィールド（インストーラのファイル名・アプリのバージョン情報に反映される）
- `src-tauri/Cargo.toml` の `[package] version`（変更後は `Cargo.lock` も追随するため一緒にコミットする）
- バージョニング: 機能追加 → マイナー更新（例: v0.6.x → v0.7.0）、修正 → パッチ更新（例: v0.6.1 → v0.6.2）

### 3. プッシュはユーザーの明示的な指示があるまで絶対にしないこと

- `git push` はユーザーが「プッシュして」等と明確に指示するまで**絶対に実行しない**
- プッシュすると本番への再デプロイが走るため、タイミングはユーザーが完全に制御する

### 4. 変更内容はドキュメントに即時反映すること

- コード変更後、同じコミットまたは直後のコミットで以下のドキュメントも更新する:
  - `README.md`（変更履歴等）
  - `CLAUDE.md`（技術仕様、ディレクトリ構成、UI設計仕様等）
  - `docs/NDLOCR-Lite-Web-AI-開発計画書.md`（該当する場合）

## プロジェクト概要

NDLOCR Lite for TOC は、国立国会図書館の NDLOCR-Lite をベースに、Tauri v2 でデスクトップアプリケーション化したもの。ISBN入力から始まる図書館向けパイプライン（SRU連携、目次PDF取得、OCR、ローカルLLM構造化、human-in-the-loopレビュー、JSONL出力）を備える。また、スタンドアロンのOCRタブ機能も保有し、AI（Claude、GPT、Gemini等）による校正機能で歴史的文書のデジタル化精度を向上させる。

> **注意:** このOCRタブ（`src/App.tsx` + TextEditor / SettingsModal）は現在 UI にマウントされていない（`src/main.tsx` が描画するのは InboxView / ReviewView / CreditsView のみ。AppBar のタブは「パイプライン」「クリエイター」）。コードは残っているが、画面からは到達できない。以降の「OCRタブ」の記述はコード上の機能説明であり、現行UIでは使えない。パイプラインのOCR（InboxView → `useOCRWorker.ts` の `processImage`）は同じ Worker を共有している。

**v0.15.0 〜: Tauri v2 によるデスクトップアプリ化**
- パイプラインモード（メイン）: ISBN → SRU（MARC-XML）→ 目次PDF取得 → OCR → ローカルLLM構造化 → human-in-the-loop レビュー → JSONL出力
- OCRタブ（補助・**現在UI未マウント**）: スタンドアロンOCR機能。Tauri Webview 内で ONNX Runtime Web（WASM）によるOCR推論を実行

**OCRタブ機能（`src/App.tsx`。現在UI未マウントのため画面からは使えない）:**
- Tauri デスクトップアプリケーションで実行。ONNX Runtime Web（WASM）によるOCR推論
- サーバーに画像を送信しない完全ローカル処理
- 文書言語セレクタ（13言語）でOCRモデルとAI校正プロンプトを自動連動
- AI（Claude, GPT, Gemini等）によるOCR結果の校正機能（文書言語に応じたプロンプト自動生成）
- 画像前処理（明るさ・コントラスト・シャープネス・二値化・ノイズ除去・傾き補正・湾曲補正・ページ分割・一括適用）
- ダークモード（OS設定追従）、多言語UI（日英）、縦書き表示モード
- 数式認識（pix2text-mfr: DeiT encoder + TrOCR decoder、LaTeX出力、MathJax表示）
- OCR結果の一括テキスト出力（リーダー線＋ファイル名区切り、選択画像 / 全画像対応）
- ImageViewer表示モード（テキストオーバーレイ・信頼度ヒートマップ・読み順表示）
- TextEditorのundo/redo（デバウンス付き編集履歴スタック）
- バッチOCR処理の中断機能
- サイドバー常設ツールバー（個別画像削除・画像追加・全画像削除）
- 複数画像選択時のOCR結果結合表示（リーダー線＋ファイル名区切り、結合状態で編集・AI校正可能）
- ブロック複数選択（Cmd/Ctrl+クリック、Shift+クリック）と除外/復活機能
- 改行削除（OCRブロック間隔から段落区切りを判定し、段落内改行のみ削除）
- VFM変換（AIを使ってOCRテキストをVivliostyle Flavored Markdownに変換、改行削除後に使用可能）

**NDLOCR-Lite v2 由来の処理（パイプラインのOCRで有効）:**
- 縦中横の再認識: 縦書き行（h > w）の中の横組み数字・英字を常に再認識し、再認識の方が文字数が長い場合のみ採用する（設定なし。日本語モデルのみ）
- 異体字包摂（旧字体・異体字→新字体）: 出力時にのみ適用する（entries.jsonl / CiNii JSON / 目次PDF）。review.json・draft.json・ReviewView の表示・編集は原文のまま

詳細な開発計画は `docs/NDLOCR-Lite-Web-AI-開発計画書.md` を参照。

## 技術スタック

- **フレームワーク:** Vite + React 19 + TypeScript
- **デスクトップ:** Tauri v2（WKWebView内でOCR/WASM動作確認済み）
- **OCRランタイム:** onnxruntime-web 1.17.3（WASM CPUバックエンド）。モデル・推論処理は NDLOCR-Lite v2.0.0 準拠（PARSeq入力高さ24。onnxruntime-web は入力メタデータを公開しないため `src/worker/model-files.ts` に定数で保持）
- **PDF処理:** pdfjs-dist 4.9.0
- **OCR処理:** Web Worker（非同期）
- **ローカルLLM:** Ollama互換APIエンドポイント（reqwest経由、CORS回避）
- **埋め込み:** bge-m3:latest（1024次元、Ollama経由。Rust の ollama_embed で L2 正規化してから返す）
- **フォルダ選択:** tauri-plugin-dialog
- **モデルキャッシュ:** IndexedDB（OCR結果履歴のみ）
- **差分表示:** diff-match-patch
- **状態管理:** React Context + useReducer
- **デプロイ:** Netlify（OCRタブのみ。OCRタブは現在UI未マウント。COOP/COEPヘッダー必須）

## コマンド

```bash
npm install          # 依存パッケージのインストール
npm run dev          # 開発サーバー起動（localhost:5173）
npm run build        # プロダクションビルド
npm run preview      # ビルド結果のプレビュー
npm run test         # ユニットテスト実行（Vitest）
npm run test:watch   # テスト監視モード
npm run mcp-server   # MCPテスト用モックサーバー起動（localhost:3456）
```

## ディレクトリ構成

```
ndlocr-lite-web-ai/
├── public/
│   └── models/           # ONNXモデルファイル（約157MB合計。実体は src-tauri/resources/models/ へのシンボリックリンク、NDLOCR-Lite v2.0.0）
│       ├── deim-s-1024x1024-261124.onnx                      # レイアウト検出（40MB）
│       ├── parseq-ndl-24x256-30-tiny-499epoch-261124.onnx    # 文字認識 ≤30文字（37MB、入力 24×256）
│       ├── parseq-ndl-24x384-50-tiny-278epoch-261124.onnx    # 文字認識 ≤50文字（38MB、入力 24×384）
│       └── parseq-ndl-24x768-100-tiny-153epoch-261124.onnx   # 文字認識 ≤100文字（43MB、入力 24×768）
├── src/
│   ├── App.tsx               # メインアプリコンポーネント
│   ├── main.tsx              # エントリポイント
│   ├── ai/
│   │   ├── direct-api.ts          # Direct APIコネクタ（Anthropic/OpenAI/Google/Groq）
│   │   ├── mcp-connector.ts       # MCP Serverコネクタ（Streamable HTTP）
│   │   ├── sru-client.ts          # ISBN→SRU→MARC-XMLパース（880リンク解決・856選別・AVA所蔵）
│   │   ├── toc-structuring.ts     # ローカルLLMによる目次OCR構造化（非TOCページ事前除外）
│   │   ├── embeddings.ts          # bge-m3 埋め込み（書籍レベル + チャンクレベル）
│   │   ├── boilerplateHeadings.ts # 定型見出し（はじめに・あとがき・参考文献 等）の判定。完全一致のみ。該当エントリは埋め込みを計算しない
│   │   └── cinii-client.ts        # ISBN→CiNii Books OpenSearch→NCID解決
│   ├── components/
│   │   ├── layout/
│   │   │   ├── SplitView.tsx      # リサイズ可能な左右分割パネル
│   │   │   ├── BottomToolbar.tsx  # ボトムバー（Upload + 処理時間表示）
│   │   │   ├── Header.tsx         # ヘッダー（バージョンバッジ + AI接続ステータス + 言語/テーマ切替）
│   │   │   └── Footer.tsx         # フッター（クレジット表記）
│   │   ├── editor/
│   │   │   ├── TextEditor.tsx     # 編集可能テキストエリア + AI校正 + 検索置換 + 縦書き表示 + undo/redo
│   │   │   └── DiffView.tsx       # 差分表示（accept/reject UI付き）
│   │   ├── viewer/
│   │   │   ├── ImageViewer.tsx    # 画像表示（ズーム/スクロール + 領域選択 + 表示モード切替）
│   │   │   └── ImagePreprocessPanel.tsx # 画像前処理パネル（明るさ・コントラスト・二値化・傾き補正・湾曲補正等）
│   │   ├── settings/SettingsModal.tsx # AI校正 / OCRモデル / ローカルLLM / キャッシュ設定
│   │   └── ...                    # その他UIコンポーネント
│   ├── hooks/
│   │   ├── useAISettings.ts       # AI設定管理hook
│   │   ├── useI18n.ts             # 多言語対応hook（日英）
│   │   └── useTheme.ts            # ダークモード切替hook（OS設定追従）
│   ├── i18n/                      # 多言語リソース（ja, en）
│   ├── pipeline/
│   │   ├── api.ts                 # Tauri invoke ラッパー（型付け・エラー変換）
│   │   └── types.ts               # BookManifest / TocEntry / OutputBook 等の型定義
│   ├── output/
│   │   ├── writer.ts              # JSONL出力（books.jsonl / entries.jsonl、book_id/entry.idキーでupsert）
│   │   ├── tocPdf.ts              # 目次PDF出力（1書籍1PDF、pdf-lib + IPAexゴシック）
│   │   ├── ciniiExport.ts         # CiNii ID付き目次JSONL出力（単体、埋め込みなし）+ 照会ログ。レコード組立・出力先解決を一括出力と共有
│   │   ├── ciniiBatchExport.ts    # CiNii ID付き目次JSON一括出力（複数書籍→1つのJSON配列、既知NCIDはcinii_books.jsonlから再利用）
│   │   └── jsonlBatchExport.ts    # JSONL一括再出力（埋め込み付き、複数書籍→books.jsonl/entries.jsonlをupsert、逐次処理・書籍間で中断可能・ログなし）
│   ├── views/
│   │   ├── InboxView.tsx          # 書籍キュー（ISBN入力・CSV一括・SRU解決ログ・処理状態管理・CiNii JSON一括出力・JSONL一括再出力。カードは書名＋MMS ID・ISBN 表示。書名/ISBNは list_books が sru_meta.json から付与する表示専用値で manifest.json には保存しない）
│   │   ├── ReviewView.tsx         # human-in-the-loop レビュー（PDF表示・エントリ編集・自動保存・出力確認）
│   │   ├── EntryEditor.tsx        # 目次エントリ編集（テーブル/Markdown切替・ページフィルタ・キーボード操作・「＋ 追加 ▾」で選択行の上/下/最下部に挿入）
│   │   └── entryInsert.ts         # エントリ挿入の純粋関数（選択行の階層・元ページを引き継ぎ、挿入後に seq を表示順で 1 から振り直す）
│   ├── utils/
│   │   ├── crypto.ts              # APIキー暗号化（Web Crypto API）
│   │   ├── imagePreprocess.ts     # 画像前処理ユーティリティ
│   │   ├── characterInclusion.ts  # 異体字包摂（旧字体・異体字→新字体。変換表は src/config/character_inclusion_mapping.csv を ?raw で取り込み）
│   │   ├── sruConfig.ts           # SRU接続設定（エンドポイント・所蔵フィルタ、localStorage永続）
│   │   ├── ollamaConfig.ts        # ローカルLLM設定（モデル・URL・useVision、localStorage永続）
│   │   ├── outputConfig.ts        # 出力ディレクトリ設定（localStorage永続）
│   │   ├── folderPicker.ts        # Tauriネイティブフォルダ選択ダイアログラッパー
│   │   ├── exportTEI.ts           # TEI P5 XMLエクスポート（未使用、将来削除予定）
│   │   ├── exportHOCR.ts          # hOCRエクスポート（未使用、将来削除予定）
│   │   └── dewarp.ts              # 湾曲補正（大津二値化 + ストリップ曲率計測 + バイリニア補間）
│   ├── worker/
│   │   ├── math-recognizer.ts     # 数式認識（DeiT encoder + TrOCR decoder + BPEトークナイザー）
│   │   ├── model-files.ts         # 日本語モデルのファイル名・PARSeq入力形状（高さ24）・OCRモデルバージョンの定義
│   │   ├── layout-postprocess.ts  # レイアウト検出の後処理（同一クラス重なり抑制・信頼度しきい値0.25。純粋関数）
│   │   ├── parseq-decode.ts       # PARSeq出力のデコード・「、。」前後スペース除去（純粋関数）
│   │   ├── recognition-cascade.ts # カスケード制御（30→50→100の繰り上げ・100文字モデルの左右分割。純粋関数）
│   │   ├── tate-chu-yoko.ts       # 縦中横（ブロック分割・成分数カウント・採否判定。ORT非依存、認識器は注入）
│   ├── types/
│   │   ├── ai.ts                  # AI関連の型定義
│   │   └── model-config.ts        # OCRモデル構成の型定義（認識言語・数式認識）
│   └── ...                   # OCR処理、hooks、utils等
├── src-tauri/
│   ├── src/lib.rs                 # Rust commands（fs/Ollama/SRU/PDF取得/JSONL出力/フォルダ削除）。book_id・stage名・PDFファイル名は validate_path_id で英数字・_・- のみ許可
│   ├── Cargo.toml                 # tauri + reqwest + tauri-plugin-dialog
│   ├── capabilities/default.json  # dialog:allow-open 権限
│   └── resources/models/          # ONNXモデル実体（public/models/ はシンボリックリンク）
├── docs/
│   ├── NDLOCR-Lite-Web-AI-開発計画書.md
│   └── output-schema.md           # postgres投入スキーマ定義
├── public/
│   └── fonts/
│       └── ipaexg.ttf             # 目次PDF出力用日本語フォント（IPAexゴシック）
├── DESIGN.md                      # パイプライン設計仕様（SRU連携・レビューUI修正計画）
├── CLAUDE.md                      # このファイル
├── netlify.toml              # Netlifyデプロイ設定（COOP/COEPヘッダー）
├── vite.config.ts
├── tsconfig.json
└── package.json
```

## パイプライン処理フロー（v0.15.0〜）

```
ISBN入力（単体 / CSV一括）
  → SRUクライアント（src/ai/sru-client.ts）
    - MARC-XML取得・880リンク解決（/Jpan等のスクリプトコード除去が必要）
    - 856選別（$3=Inhaltsverzeichnis + $q=PDF）→ 目次PDF URL
    - AVA所蔵チェック（holdingFilterField/Value）→ MMS ID
  → PDF取得（Rust: download_pdf → inbox/）
  → PDF読み込み失敗の扱い（src/pipeline/pdfLoadError.ts classifyPdfLoadError）: 破損（InvalidPDFException）・
    ページ0枚・ファイル欠損は書籍を status 'error' にし、理由を manifest.json の error_reason に保存
    （set_book_status の reason 引数。error 以外へ遷移すると消える）。一時的な失敗はログ表示のみ。
    error の書籍は「OCR → LLM処理（再試行）」で再実行可能
  → OCR（InboxView.processBook: pdfToProcessedImages scale=2.0 → DEIM+PARSeq）
  → LLM構造化（src/ai/toc-structuring.ts）
    - 非TOCページ事前除外（…数字パターン or 200文字超のページのみ送信）
    - Ollama互換API（num_ctx=8192）
    - パーサ: entries キー / 素の配列 / コードフェンス付き に対応
  → ReviewView（human-in-the-loop）
    - PDF画像: scale=2.0フル解像度, imageDataToDataUrl（サムネイル不使用）
    - エントリ編集: ページフィルタ / Enter→次行 / Escape→キャンセル / OCR原文表示
    - 自動保存: entries変更から1.5秒後にdraft.jsonへデバウンス保存。出力済み（exported/exported_no_embed）の
      書籍を開き直して編集した場合は review.json にも同時保存（reviewed: true を付与）し、CiNii出力・一括出力が
      常に最新の内容を読めるようにする。この場合ヘッダーに「JSONL未再出力」バッジを表示（entries.jsonl / books.jsonl
      は再出力するまで前回時点の内容のまま。埋め込みの自動再計算はコストが高いため行わない）。
      自動保存・バッジの対象はEntryEditor経由の人的編集のみ（userEditedRefで判定）。書籍を開いた直後の
      初回描画では発火しない
    - 出力済みの書籍を開いた場合、review.json を優先して読み込む（無ければ draft.json にフォールバック）
    - 承認時: 出力先確認ダイアログ（フォルダ選択可）
  → 埋め込み（bge-m3: チャンクレベル + 書籍レベル）
    - 定型見出し（はじめに・あとがき・参考文献 等。boilerplateHeadings.ts の `isBoilerplateHeading`、正規化後の完全一致、
      著者名の有無は不問）のエントリは埋め込みをスキップし、entries.jsonl の `embedding` キーを欠損させる（行は出力する）。
      書名前置きの埋め込みが書名に近い検索で本文の章より上位に来る検索ノイズを避けるため。失敗ではないので
      exported_no_embed にはならない（embedEntries が結果に含めないだけで例外も出さない）
  → JSONL出力（books.jsonl + entries.jsonl、出力先設定可。book_id / entry.id をキーに upsert するため
    再承認しても行が重複しない）
    - entries.jsonl の heading_text / contributor は出力時に異体字包摂（旧字体・異体字→新字体）を適用した値。
      原文は heading_text_original / contributor_original（null 可）に残す（writer.ts buildOutputEntries で
      書き出し時に変換。review.json / draft.json / ReviewView は原文のまま。raw_ocr_text は変換しない）
    - チャンク埋め込みの入力（embeddings.ts buildEmbedText）は親見出し・見出し・著者を新字体にする
      （書籍タイトルはそのまま）。books.jsonl は変換しない
  → JSONL再出力（任意・手動: 1冊単位はReviewViewの「JSONL再出力（埋め込み付き）」ボタン、出力済みの書籍を編集後に
    承認フローを経ずbooks.jsonl/entries.jsonlへ反映。review/done画面から実行可能。複数冊まとめてはInboxViewで
    承認済み/出力済み書籍を複数選択→「選択をJSONL一括再出力（埋め込み付き）」ボタン。Ollama埋め込みがボトルネックの
    ため書籍は並列処理せず1冊ずつ逐次処理し、「中断」ボタンで書籍と書籍の間だけ安全に停止できる。埋め込み失敗は
    致命的にせずその書籍のみexported_no_embedにして続行する。upsertのため繰り返し実行しても重複しない。
    ログファイルは書かず、結果パネル表示のみ）
  → 目次PDF出力（任意・手動: ReviewViewの「PDF出力」ボタン、1書籍1PDF、ファイル名はMMS ID。承認前後どちらの画面からも実行可能。見出し・著者名は新字体に変換、書籍タイトルは変換しない）
  → CiNii JSON出力（任意・手動: ReviewViewの「CiNii JSON出力」ボタン、対象は review.json のみ。toc[].seqは
    削除による欠番を詰め直した1始まりの表示用連番で、内部のseq/idキーとは独立。toc の見出し・著者名は新字体に変換、書誌情報のタイトル等は変換しない）
  → CiNii JSON一括出力（任意・手動: InboxViewで承認済み/出力済み書籍を複数選択 →「選択をCiNii JSON一括出力」ボタン、
    1つのJSON配列ファイルにまとめて出力。既知NCIDはcinii_books.jsonlから再利用しCiNii照会をスキップ）

データパス（macOS）:
  ~/Library/Application Support/com.nobu.ndltococr/data/
    inbox/     # ダウンロードした目次PDF
    work/{mmsId}/  # manifest.json / ocr.json / ocr_meta.json / draft.json / sru_meta.json / review.json
                   # ocr_meta.json = {ocr_model_version, ocr_at}。OCR実行時に保存（再OCRで上書き）。books.jsonl の
                   # ocr_model_version はここから読み、無ければ "1.0.0"（v0.20.0 より前にOCRした書籍）
    output/    # books.jsonl / entries.jsonl（設定で変更可）
      toc_pdf/{mmsId}.pdf  # 目次PDF（見出し・著者名、ページ番号なし）
      cinii_books.jsonl    # CiNii ID付き目次JSONL（埋め込みなし、1書籍1行、単体出力+一括出力の新規照会分がupsertされる）
      cinii_export.log     # CiNii照会・出力ログ（exported_at で JSONL/JSON と突合、一括出力は末尾にBATCH集計行）
      cinii_batch_YYYYMMDD-HHmmss.json  # CiNii ID付き目次JSON一括出力（複数書籍をまとめた配列、InboxViewから手動生成、秒まで含むファイル名）
    done/      # 処理済みPDF（将来用）
```

## OCR処理フロー

```
入力（JPG/PNG/PDF）
  → imageLoader / pdfLoader → ImageData
  → Web Worker
    1. DEIMv2 レイアウト検出 → テキスト行矩形 + 文字数カテゴリ
       - 信頼度 > 0.25、矩形を [0, max(幅,高さ)] にクリップ、同一クラスで交差/小さい方の面積 ≥ 0.9 の矩形は小さい方を除外
       - 行（line_*）はクラス非依存の IoU NMS（しきい値0.2）を維持（上流 v2 は iou_threshold を使っていないが、line_main/line_title の二重検出を防ぐため）
    2. カスケード文字認識（PARSeq × 3モデル、NDLOCR-Lite v2.0.0 準拠）
       - charCountCategory=3 → PARSeq-30（結果≥25文字 → PARSeq-50）
       - charCountCategory=2 → PARSeq-50（結果≥45文字 → PARSeq-100）
       - その他             → PARSeq-100（結果≥98文字かつ横長なら左右半分に分けて認識し連結）
       - 前処理: 90度回転は h > w*0.8、BGR順、x/127.5-1。デコード: argmax→0で打ち切り→charList[i-1]（重複除去しない）
       - 縦書き行（h > w）は常に縦中横の再認識（再認識の方が長い場合のみ採用。設定なし）
    3. 読み順ソート（縦書き右→左）
  → メインスレッド → 結果表示 + IndexedDB保存
```

## 開発フェーズ（現在の状態）

**OCRタブ（Netlify / Webアプリ。現在UI未マウント）:**
- [x] Phase 1: フォーク＆セットアップ
- [x] Phase 2: レイアウト改修（SplitView、TextEditor、ズーム/パン）
- [x] Phase 3: AI接続機能（Direct API / MCP Server、設定パネル拡張）
- [x] Phase 4: AI校正機能（DiffView、個別accept/reject、ボトムツールバー）
- [x] Phase 5: 仕上げ・デプロイ（エラーハンドリング、レスポンシブ、デプロイ最適化）

**パイプラインタブ（Tauri デスクトップ）:**
- [x] ISBN→SRU→MARC-XMLパース（880リンク解決・856選別・AVA所蔵チェック）
- [x] PDF取得（Rustコマンド）
- [x] InboxView: ISBN単体/CSV一括入力・SRU解決ログ・書籍キュー管理・削除
- [x] SettingsModal: AI校正 / OCRモデル / ローカルLLM / キャッシュ タブ
- [x] ローカルLLM設定: モデル・URL・useVisionチェックボックス（Ollama互換）
- [x] LLM目次構造化: num_ctx=8192・非TOCページ除外・パーサ堅牢化
- [x] ReviewView: フル解像度PDF表示（scale=2.0）・ページフィルタ・自動保存・出力確認ダイアログ
- [x] EntryEditor: テーブル/Markdown切替・ページ別フィルタ・Enter/Esc操作・OCR原文対比
- [x] 書籍レベル埋め込み（bge-m3, title+subjects）+ チャンクレベル埋め込み（親見出し前置）
- [x] JSONL出力（books.jsonl / entries.jsonl）・出力先設定（フォルダ選択）・upsertによる再出力対応（book_id/entry.idキーで重複しない）
- [x] MARC 880リンク解決バグ修正（/Jpanスクリプトコード除去）
- [x] 目次PDF出力（pdf-lib + IPAexゴシック、1書籍1PDF、ReviewViewの承認前後どちらの画面からも手動生成可能）
- [x] CiNii Books ID 付き目次JSONL出力（埋め込みなし、`cinii_books.jsonl` + `cinii_export.log`、ReviewViewから手動生成。toc[].seqは1始まりの表示用連番）
- [x] CiNii JSON一括出力（InboxViewで複数書籍選択 → 1つのJSON配列ファイル、既知NCIDはcinii_books.jsonlから再利用）
- [x] 出力済み書籍の再編集対応（review.json優先読み込み・編集の自動保存がreview.jsonにも波及・「JSONL未再出力」バッジ・「JSONL再出力（埋め込み付き）」ボタン）
- [x] JSONL一括再出力（InboxViewで複数書籍選択 → books.jsonl/entries.jsonlを埋め込み付きでupsert。CiNii一括出力と選択セット共有、逐次処理・書籍間中断対応、ログファイルなし）
- [x] NDLOCR-Lite v2.0.0 への更新（モデル差し替え・前後処理・カスケード・縦中横・異体字包摂。v0.20.0）
- [ ] LLMプロンプト品質改善（qwen2.5系での構造化精度、保留中）

## UI設計仕様

### メイン画面レイアウト

> 以降のメイン画面・設定パネル・AI校正フローの仕様は OCRタブ（`src/App.tsx`）のもので、現在UI未マウント（`main.tsx` は InboxView / ReviewView / CreditsView のみ描画）。

```
┌─────────────────────────────────────────────────────────────────┐
│ [N] NDLOCR-Lite Web AI  v0.4.3   [🌙] [🌐] [AI connected] [Settings] │  ← ヘッダーバー
├───────────────────────────┬─────────────────────────────────────┤
│                           │  OCR result  [AI校正][コピー][ダウンロード]│
│   Original image          │                                     │
│                           │  第八章　職員、庁舎、財政、          │
│   ┌───┐ ┌───┐ ┌──┐       │  記念行事等                         │
│   │   │ │   │ │  │       │                                     │
│   │縦 │ │縦 │ │縦│       │  一、職員                            │
│   │書 │ │書 │ │書│       │  Ａ　司書職員の研修                  │
│   │テ │ │テ │ │テ│       │                                     │
│   │キ │ │キ │ │キ│       │  昭和二十六年度（第四回）研修に      │
│   │ス │ │ス │ │ス│       │  引続き、昭和二十七年度……           │
│   │ト │ │ト │ │ト│       │                                     │
│   └───┘ └───┘ └──┘       │  ██本年度も單位██ → 本年度も単位    │
│                           │   ↑赤背景(削除)    ↑緑背景(追加)    │
│   page 1/25  1024x1536px  │                                     │
├───────────────────────────┴─────────────────────────────────────┤
│ [Upload image/PDF]                OCR:2.3s  AI:1.1s  3corrections│  ← ボトムバー
└─────────────────────────────────────────────────────────────────┘
```

### 各パネルの仕様

**ヘッダーバー:**
- 左: アプリアイコン + アプリ名 + バージョンバッジ
- 右: ダークモード切替 + 言語選択（日英） + AI接続ステータスバッジ（connected=緑 / disconnected=灰）+ Settingsボタン

**OCR開始前（Pending画面）:**
- 文書言語セレクタ（OCR開始ボタンの左横）: 日本語（デフォルト）/ English / Deutsch / Français / Español / Português / Italiano / Nederlands / Čeština / Polski / Dansk / Norsk / Suomi
- 文書言語に応じてOCRモデル（ja/european）を自動選択。モデル切替はOCR実行時にWorkerを遅延再初期化
- 数式認識有効時、領域選択後に「数式として認識」ボタンを表示

**左パネル（ImageViewer）:**
- 元画像の表示（Fit-to-viewで自動フィット、+/−ボタンとCtrl+ホイールでカーソル中心ズーム）
- ダブルクリックで2倍ズーム、ズーム済みならFit-to-viewにリセット
- ズーム%ラベルクリックで100%表示
- パン/選択モード切替: パンモード（ドラッグで画像移動）と選択モード（ドラッグで領域選択）
- Spaceキー押下中の一時パンモード（選択モード中でもSpaceでパン操作可能）
- ボタンズーム時のスムーズトランジション
- OCR検出されたテキスト行の矩形をオーバーレイ（青枠、半透明）
- 表示モード切替: テキストオーバーレイ（認識テキストを画像上に表示）、信頼度ヒートマップ（赤=低→緑=高）、読み順番号バッジ
- 領域選択: 選択モードでマウスドラッグ → オレンジ枠ハイライト → 「選択領域のOCRを開始」ボタンで部分OCR
- 画像下部にページ番号（page N/M）と画像サイズ表示

**右パネル（TextEditor）:**
- OCR結果の編集可能テキストエリア
- フォント: monospace、サイズ: 10-24px（スライダーで調整可能）、line-height: 1.9
- 縦書き表示モード切替対応（writing-mode: vertical-rl）
- テキスト検索・置換機能（Ctrl+F、単一/全置換、マッチナビゲーション）
- 行番号表示（スクロール同期、縦書き時は上部に右→左で表示）
- ビューポート高さの70-80%、overflow-y: auto でスクロール可能
- パネル上部にボタン群: undo/redo、検索、行番号、縦書き切替、「AI校正」（紫グラデーション）「コピー」「TXT」「一括TXT」（現在表示中のテキスト/OCR結果が対象）
- 複数画像選択時: 結合テキストをエディタに表示（「N件を結合表示中」バッジ）、編集・AI校正・コピー・ダウンロード可能。単一選択に戻る際、編集済みなら破棄確認ダイアログ
- AI校正後の差分表示: 削除部分＝赤背景+取消線、追加部分＝緑背景のインライン表示
- 各修正箇所に✓（適用）/✗（却下）ボタン、ctrl+zでアンドゥ可能
- 「新しいファイルを処理」クリック時にOCR結果の破棄確認ダイアログを表示
- AI未接続（接続テスト未実施）時に「AI校正」ボタンを押すと警告ダイアログを表示

**SplitView:**
- 左右パネルのリサイズ可能スプリッタ（デフォルト50:50）

**ボトムツールバー:**
- 左: 「Upload image/PDF」ボタン（青アクセント）
- 右: OCR処理時間、AI校正時間、修正件数の表示

### 設定パネル（Settingsモーダル）

```
┌─────────────────────────────────────────┐
│ AI settings                              │
│ Configure AI connection for proofreading │
├─────────────────────────────────────────┤
│                                          │
│ Connection type                          │
│ ┌──────────────┐ ┌──────────────┐       │
│ │ ★Direct API  │ │  MCP server  │       │
│ └──────────────┘ └──────────────┘       │
│                                          │
│ Provider                                 │
│ ┌──────────────────────────────────┐    │
│ │ Anthropic (Claude)           ▼   │    │
│ └──────────────────────────────────┘    │
│                                          │
│ API key                                  │
│ ┌──────────────────────────────────┐    │
│ │ sk-ant-xxxx...xxxx               │    │
│ └──────────────────────────────────┘    │
│ ⓘ Stored locally. Never sent to server. │
│                                          │
│ Model                                    │
│ ┌──────────────────────────────────┐    │
│ │ claude-sonnet-4-20250514     ▼   │    │
│ └──────────────────────────────────┘    │
│                                          │
│ Proofreading prompt                      │
│ ┌──────────────────────────────────┐    │
│ │ You are an expert OCR proof-     │    │
│ │ reader for historical Japanese   │    │
│ │ documents. Compare the OCR text  │    │
│ │ with the original image and fix  │    │
│ │ recognition errors. Preserve     │    │
│ │ original orthography (旧字体).   │    │
│ │ Return only the corrected text.  │    │
│ └──────────────────────────────────┘    │
│                                          │
│ ── MCP configuration (when selected) ──  │
│                                          │
│ MCP server URL                           │
│ ┌──────────────────────────────────┐    │
│ │ https://mcp.example.com/sse      │    │
│ └──────────────────────────────────┘    │
│                                          │
│ Server name                              │
│ ┌──────────────────────────────────┐    │
│ │ my-ai-server                     │    │
│ └──────────────────────────────────┘    │
│                                          │
│          [Test connection]  [Save]       │
└─────────────────────────────────────────┘
```

### 設定パネルの仕様

**接続モード切替（タブ形式）:**
- Direct API（デフォルト選択）: ブラウザ→AI API直接呼び出し
- MCP Server: MCPサーバーURL指定で任意のAIに接続

**Direct APIモードの項目:**
- Provider選択: Anthropic (Claude) / OpenAI (GPT) / Google (Gemini) / Groq / Custom endpoint
- API key: password入力欄。localStorageにWeb Crypto APIで暗号化保存
- Model: プロバイダに応じたモデル一覧（ドロップダウン）
- Proofreading prompt: textarea。デフォルトで旧字体保存を指示する校正プロンプト

**MCP Serverモードの項目:**
- MCP server URL: SSEエンドポイントのURL
- Server name: 識別用の名前

**アクション:**
- Test connection: 接続テスト（成功/失敗をフィードバック）
- Save: 設定をlocalStorageに保存

### AI校正フロー

```
[AI校正ボタン] クリック
  → ローディング表示
  → 現在のOCRテキスト + 元画像(base64) を AI に送信
  → AI が画像とテキストを比較、修正テキストを返却
  → diff-match-patch で元テキストと修正テキストを比較
  → テキストエリア上に差分をインライン表示:
      削除部分 → 赤背景 + 取り消し線
      追加部分 → 緑背景
  → 各差分箇所に accept(✓) / reject(✗) ボタン表示
  → ctrl+z で判断を1つ前に戻す
  → 「選択を適用」で個別判断を反映、または「全て適用」「全て却下」
  → ボトムバーに修正件数・処理時間を表示
```

## 重要な制約・ルール

### COOP/COEPヘッダー

ONNX Runtime WASMがSharedArrayBufferを使うため、以下のレスポンスヘッダーが必須。netlify.toml で設定済み。

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

### NDLMoji.yaml の読み込みキャッシュ

`/config/NDLMoji.yaml`（文字認識用の文字セット定義）は `src/worker/text-recognizer.ts` のモジュールレベルでキャッシュしている。同一Worker内では初回のみfetchし、複数の `TextRecognizer` インスタンス間で共有する。これはインスタンスごとにfetchしていた際に毎秒10回以上のポーリングが発生し、Netlifyの帯域を圧迫した問題への対処である。新たに `TextRecognizer` を利用するコードを追加する場合も、この仕組みを維持すること。

### NDLOCR-Lite v2.0.0 準拠の注意（v0.20.0〜）

- 日本語モデルの前処理・デコード・カスケード・縦中横は上流 v2 の Python 実装（`parseq.py` / `deim.py` / `ocr.py` の `process_cascade` / `tcy_wrapper.py`）と揃えてある。挙動を変える場合は上流との差を意識すること
- `public/config/NDLmoji.yaml` は上流と同内容だが、サロゲートペアになる4文字を `〓` に置換している。JS の `split('')` でインデックスがずれないようにするためで、charset の長さ（7141）を保つこと
- 縦中横・カスケード・レイアウト後処理・異体字包摂は ORT / Canvas に依存しない純粋関数に切り出してユニットテストしている（`src/__tests__/`）。認識器は `TcyLineReader` / `TierReader` として注入する
- 縦中横は設定なしで常に ON（`TextRecognizer.recognizeLine` が日本語モデルで常に `readWithTateChuYoko` を通す。縦長でない行は元の読み取りと同じ）。旧版が `localStorage` の `ndlocrlite_model_config` に保存した `tateChuYoko` キーは読み込み時に無視する
- 異体字包摂は出力時のみ。変換箇所は `writer.ts buildOutputEntries`（entries.jsonl）、`ciniiExport.ts toCiniiTocEntry`（CiNii JSON 単体・一括共通）、`tocPdf.ts prepareTocPdfEntries`（目次PDF）、`embeddings.ts buildEmbedText`（チャンク埋め込み）。SRU 由来の書誌情報（書籍タイトル等）と books.jsonl は変換しない。CiNii 一括出力は既知 NCID を再利用しても toc は毎回 review.json から作り直して変換する

### コーディング規約

- 言語: TypeScript（strict mode）
- コンポーネント: React関数コンポーネント + Hooks
- スタイル: 既存のCSSファイルの規約に従う
- 新規コンポーネントは `src/` 配下に適切に配置する
- 日本語コメント可（UIテキストは日英2言語対応。OCR対応言語の追加に合わせてUI言語も拡充予定）

### AI校正関連の設計方針

- AIへの接続は2モード: Direct API（ブラウザ→AI API直接）と MCP Server
- APIキーはlocalStorage + Web Crypto APIで暗号化保存。サーバーには送信しない
- 歴史的文書の旧字体を現代字体に変換しないこと（デフォルトプロンプトで明示）
- 差分表示: 削除＝赤背景、追加＝緑背景のインラインハイライト

### 対応環境・モバイル方針

- **主要ターゲット:** デスクトップPC / タブレット横向き（画面幅768px以上）
- **モバイル（スマートフォン）は積極的にサポートしない。** 理由は以下のとおり:
  - 左右並列表示（画像＋テキスト比較）がスマートフォンの画面幅（360〜430px）では成立しない
  - 146MBのモデルダウンロードがモバイル回線では負担が大きい
  - WASM CPU推論がモバイル端末では処理速度・バッテリー消費の面で厳しい
  - diff表示のaccept/rejectボタンがタッチ操作では正確に操作しにくい
- **モバイルアクセス時の対応:** 画面幅768px未満でアクセスした場合、「PC環境での利用を推奨」するメッセージを表示する。それでも使う場合は上下配置にフォールバックするが、これは最低限の対応であり最適化は行わない
- **対応ブラウザ:** Chrome / Firefox / Safari / Edge の最新版（WebAssembly + IndexedDB + Web Worker対応が必須）

### ライセンス

- 本プロジェクトの追加コード: MIT License
- OCRモデル・アルゴリズム: NDLOCR-Lite（国立国会図書館、CC BY 4.0）
- Web移植ベースコード: ndlocrlite-web（橋本雄太氏）
- UI拡張機能（ダークモード、画像前処理、多言語UI等）: 宮川創氏（筑波大学）、MIT License
- 目次PDF出力用フォント: IPAexゴシック（IPA、IPAフォントライセンスv1.0）— `public/fonts/`
- 異体字包摂の変換表（`src/config/character_inclusion_mapping.csv`）: NDLOCR-Lite v2.0.0 同梱。出典は国立国会図書館 tugidigi-web（ndl-lab/tugidigi-web）の `jd_book.json`（CC BY 4.0 の NDLOCR-Lite の一部として帰属表示を維持）
- 帰属表示を必ず維持すること

## 上流リポジトリ

- **origin:** ogwata/ndlocr-lite-web-ai（本リポジトリ）
- **upstream:** yuta1984/ndlocrlite-web（フォーク元）
- **元のOCRエンジン:** ndl-lab/ndlocr-lite
- **UI拡張元:** somiyagawa/ndlocr-lite-web-ai-deluxe（宮川創氏）


<claude-mem-context>
# Recent Activity

<!-- This section is auto-generated by claude-mem. Edit content outside the tags. -->

### Jun 21, 2026

| ID | Time | T | Title | Read |
|----|------|---|-------|------|
| #237 | 5:55 PM | ⚖️ | Critical ReviewView bugs documented with root cause analysis and phased fix plan | ~792 |
</claude-mem-context>