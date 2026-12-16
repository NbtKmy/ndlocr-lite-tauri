use serde::{Deserialize, Serialize};
use std::fs;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri::ipc::Response;

// ─── 状態機械 ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum BookStatus {
    Resolving,
    ResolveFailed,
    Pending,
    OcrDone,
    LlmDone,
    ReviewPending,
    Approved,
    Exported,
    ExportedNoEmbed,
    /// 再試行しても直らない失敗（目次PDFの破損・欠損など）。理由は error_reason に保存
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BookManifest {
    pub book_id: String,
    pub source_pdf: String,
    pub status: BookStatus,
    pub page_count: Option<u32>,
    pub ocr_model_version: Option<String>,
    pub llm_model: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolve_fail_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_reason: Option<String>,
}

// ─── ヘルパー ────────────────────────────────────────────────────────────────

fn data_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("data")
}

/// ファイルパスの1要素として使う識別子（book_id = MMS ID、stage 名）の検証。
/// book_id は SRU 応答由来の外部入力なので、`../` 等でデータフォルダの外を指せないよう
/// 英数字・`_`・`-` のみを許可する（MMS ID は数字のみ）
fn validate_path_id(kind: &str, id: &str) -> Result<(), String> {
    if !id.is_empty()
        && id.len() <= 128
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        Ok(())
    } else {
        Err(format!("Invalid {kind}: {id:?}"))
    }
}

fn work_dir(app: &AppHandle, book_id: &str) -> Result<PathBuf, String> {
    validate_path_id("book_id", book_id)?;
    Ok(data_dir(app).join("work").join(book_id))
}

fn now_unix() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .to_string()
}

// ─── Tauri コマンド ──────────────────────────────────────────────────────────

#[tauri::command]
async fn list_inbox(app: AppHandle) -> Result<Vec<String>, String> {
    let inbox = data_dir(&app).join("inbox");
    fs::create_dir_all(&inbox).map_err(|e| e.to_string())?;
    let mut pdfs: Vec<String> = fs::read_dir(&inbox)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| {
            e.path()
                .extension()
                .and_then(|x| x.to_str())
                .map(|x| x.eq_ignore_ascii_case("pdf"))
                .unwrap_or(false)
        })
        .map(|e| e.path().to_string_lossy().to_string())
        .collect();
    pdfs.sort();
    Ok(pdfs)
}

/// 処理キューの一覧表示用（manifest.json には書き込まない）。
/// title / isbn は sru_meta.json から取り出した表示専用の値
#[derive(Serialize)]
struct BookListItem {
    #[serde(flatten)]
    manifest: BookManifest,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    isbn: Option<String>,
}

/// sru_meta.json から表示用のタイトル（titleOriginal → titleRomanized）と先頭の ISBN を取り出す。
/// ファイルが無い・読めない場合は (None, None)
fn read_display_meta(path: &std::path::Path) -> (Option<String>, Option<String>) {
    let Ok(content) = fs::read_to_string(path) else { return (None, None) };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&content) else { return (None, None) };
    let non_empty = |key: &str| {
        v.get(key)
            .and_then(|x| x.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let title = non_empty("titleOriginal").or_else(|| non_empty("titleRomanized"));
    let isbn = v
        .get("isbn")
        .and_then(|x| x.as_array())
        .and_then(|a| a.iter().filter_map(|x| x.as_str()).find(|s| !s.trim().is_empty()))
        .map(|s| s.trim().to_string());
    (title, isbn)
}

#[tauri::command]
async fn list_books(app: AppHandle) -> Result<Vec<BookListItem>, String> {
    let work = data_dir(&app).join("work");
    fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let mut books = Vec::new();
    if let Ok(entries) = fs::read_dir(&work) {
        for entry in entries.filter_map(|e| e.ok()) {
            let manifest_path = entry.path().join("manifest.json");
            if manifest_path.exists() {
                if let Ok(content) = fs::read_to_string(&manifest_path) {
                    if let Ok(m) = serde_json::from_str::<BookManifest>(&content) {
                        let (title, isbn) = read_display_meta(&entry.path().join("sru_meta.json"));
                        books.push(BookListItem { manifest: m, title, isbn });
                    }
                }
            }
        }
    }
    books.sort_by(|a, b| a.manifest.created_at.cmp(&b.manifest.created_at));
    Ok(books)
}

#[tauri::command]
async fn get_or_create_book(
    app: AppHandle,
    book_id: String,
    source_pdf: String,
) -> Result<BookManifest, String> {
    let dir = work_dir(&app, &book_id)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let manifest_path = dir.join("manifest.json");
    if manifest_path.exists() {
        let content = fs::read_to_string(&manifest_path).map_err(|e| e.to_string())?;
        return serde_json::from_str(&content).map_err(|e| e.to_string());
    }
    let manifest = BookManifest {
        book_id,
        source_pdf,
        status: BookStatus::Pending,
        page_count: None,
        ocr_model_version: None,
        llm_model: None,
        created_at: now_unix(),
        updated_at: now_unix(),
        resolve_fail_reason: None,
        error_reason: None,
    };
    let json = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    fs::write(&manifest_path, json).map_err(|e| e.to_string())?;
    Ok(manifest)
}

#[tauri::command]
async fn set_book_status(
    app: AppHandle,
    book_id: String,
    status: BookStatus,
    reason: Option<String>,
) -> Result<(), String> {
    let path = work_dir(&app, &book_id)?.join("manifest.json");
    let content = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut m: BookManifest = serde_json::from_str(&content).map_err(|e| e.to_string())?;
    // error のときだけ理由を保存し、他のステータスへ移ったら消す
    m.error_reason = if status == BookStatus::Error { reason } else { None };
    m.status = status;
    m.updated_at = now_unix();
    fs::write(&path, serde_json::to_string_pretty(&m).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn read_stage_json(
    app: AppHandle,
    book_id: String,
    stage: String,
) -> Result<serde_json::Value, String> {
    validate_path_id("stage", &stage)?;
    let path = work_dir(&app, &book_id)?.join(format!("{stage}.json"));
    let content = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&content).map_err(|e| e.to_string())
}

#[tauri::command]
async fn write_stage_json(
    app: AppHandle,
    book_id: String,
    stage: String,
    data: serde_json::Value,
) -> Result<(), String> {
    validate_path_id("stage", &stage)?;
    let dir = work_dir(&app, &book_id)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{stage}.json"));
    fs::write(&path, serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn move_to_done(app: AppHandle, pdf_path: String) -> Result<(), String> {
    let src = PathBuf::from(&pdf_path);
    let done_dir = data_dir(&app).join("done");
    fs::create_dir_all(&done_dir).map_err(|e| e.to_string())?;
    let filename = src.file_name().ok_or("invalid path")?;
    fs::rename(&src, done_dir.join(filename)).map_err(|e| e.to_string())
}

/// デフォルト出力ディレクトリのパスを返す（設定UIのプレースホルダ表示用）
#[tauri::command]
async fn get_default_output_dir(app: AppHandle) -> Result<String, String> {
    Ok(data_dir(&app).join("output").to_string_lossy().to_string())
}

#[tauri::command]
async fn delete_book(app: AppHandle, book_id: String) -> Result<(), String> {
    let dir = work_dir(&app, &book_id)?;
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    // inbox PDF も削除してキャッシュ残留・重複インポートを防ぐ
    let pdf = data_dir(&app).join("inbox").join(format!("{book_id}.pdf"));
    if pdf.exists() {
        let _ = fs::remove_file(&pdf);
    }
    Ok(())
}

// ─── Ollama ─────────────────────────────────────────────────────────────────

#[derive(Serialize)]
struct OllamaOptions {
    num_ctx: u32,
}

#[derive(Serialize)]
struct OllamaChatRequest {
    model: String,
    messages: Vec<OllamaMessage>,
    stream: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    format: Option<String>,
    options: OllamaOptions,
}

#[derive(Serialize, Deserialize, Clone)]
struct OllamaMessage {
    role: String,
    content: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    images: Option<Vec<String>>,
}

#[derive(Deserialize)]
struct OllamaChatResponse {
    message: OllamaMessage,
}

#[tauri::command]
async fn ollama_chat(
    model: String,
    system_prompt: String,
    user_prompt: String,
    images: Option<Vec<String>>,
    json_mode: bool,
    ollama_url: Option<String>,
) -> Result<String, String> {
    let url = format!(
        "{}/api/chat",
        ollama_url.as_deref().unwrap_or("http://localhost:11434")
    );

    let user_msg = OllamaMessage {
        role: "user".to_string(),
        content: user_prompt,
        images,
    };

    let body = OllamaChatRequest {
        model,
        messages: vec![
            OllamaMessage { role: "system".to_string(), content: system_prompt, images: None },
            user_msg,
        ],
        stream: false,
        format: if json_mode { Some("json".to_string()) } else { None },
        options: OllamaOptions { num_ctx: 8192 },
    };

    let resp = reqwest::Client::new()
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Ollama request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Ollama error: {}", resp.status()));
    }

    Ok(resp
        .json::<OllamaChatResponse>()
        .await
        .map_err(|e| format!("Ollama parse failed: {e}"))?
        .message
        .content)
}

/// ベクトルを L2 正規化（ノルム1）する。
/// 旧 Ollama `/api/embeddings` はノルム約25の非正規化ベクトルを返していたため、
/// Ollama のバージョンやモデルに依らずノルム1を保証する目的で適用する。
/// ノルムが 0 または非有限の場合はそのまま返す。
fn l2_normalize(v: Vec<f32>) -> Vec<f32> {
    let norm = v.iter().map(|&x| (x as f64) * (x as f64)).sum::<f64>().sqrt();
    if norm == 0.0 || !norm.is_finite() {
        return v;
    }
    v.into_iter().map(|x| (x as f64 / norm) as f32).collect()
}

#[tauri::command]
async fn ollama_embed(
    model: String,
    text: String,
    ollama_url: Option<String>,
) -> Result<Vec<f32>, String> {
    let url = format!(
        "{}/api/embed",
        ollama_url.as_deref().unwrap_or("http://localhost:11434")
    );

    #[derive(Serialize)]
    struct Req { model: String, input: String }
    #[derive(Deserialize)]
    struct Resp { embeddings: Vec<Vec<f32>> }

    let resp = reqwest::Client::new()
        .post(&url)
        .json(&Req { model, input: text })
        .send()
        .await
        .map_err(|e| format!("Embed request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Embed error: {}", resp.status()));
    }

    resp.json::<Resp>().await
        .map_err(|e| format!("Embed parse: {e}"))?
        .embeddings
        .into_iter()
        .next()
        .map(l2_normalize)
        .ok_or_else(|| "Embed error: empty embeddings array".to_string())
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

/// 任意のURLをGETしてレスポンスボディをUTF-8文字列で返す（SRU等のCORS回避用）
#[tauri::command]
async fn http_get(url: String, timeout_secs: Option<u64>) -> Result<String, String> {
    // タイムアウト未指定時は30秒をデフォルトとする（reqwest::Client::new()にはデフォルトタイムアウトがなく、
    // ハングした接続がコマンドを無期限に停止させてしまうため）
    let secs = timeout_secs.unwrap_or(30);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(secs))
        .build()
        .map_err(|e| format!("http_get client build failed: {e}"))?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                format!("http_get timeout ({secs}s): {url}")
            } else {
                format!("http_get failed: {e}")
            }
        })?;
    if !resp.status().is_success() {
        return Err(format!("http_get error: {}", resp.status()));
    }
    resp.text().await.map_err(|e| {
        if e.is_timeout() {
            format!("http_get timeout ({secs}s): {url}")
        } else {
            format!("http_get read failed: {e}")
        }
    })
}

/// URLからPDFをダウンロードしてinboxディレクトリに保存、保存先フルパスを返す
// PDFファイル転送はhttp_getの対話的なルックアップとは異なり、サーバー側の応答が遅くても
// 進行中であれば打ち切りたくないため、30秒より長い120秒を固定値として使う
// （reqwest::Client::new()にはデフォルトタイムアウトがなく、ハングした接続がコマンドを無期限に停止させてしまう）
const DOWNLOAD_PDF_TIMEOUT_SECS: u64 = 120;

#[tauri::command]
async fn download_pdf(app: AppHandle, url: String, filename: String) -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(DOWNLOAD_PDF_TIMEOUT_SECS))
        .build()
        .map_err(|e| format!("download_pdf client build failed: {e}"))?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                format!("download_pdf timeout ({DOWNLOAD_PDF_TIMEOUT_SECS}s): {url}")
            } else {
                format!("download_pdf failed: {e}")
            }
        })?;
    if !resp.status().is_success() {
        return Err(format!("download_pdf error: {}", resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| {
        if e.is_timeout() {
            format!("download_pdf timeout ({DOWNLOAD_PDF_TIMEOUT_SECS}s): {url}")
        } else {
            format!("download_pdf read: {e}")
        }
    })?;
    // filename は `{mmsId}.pdf`（mmsId は SRU 応答由来）。データフォルダの外に書けないよう検証する
    let stem = filename
        .strip_suffix(".pdf")
        .ok_or_else(|| format!("Invalid filename: {filename:?}"))?;
    validate_path_id("filename", stem)?;
    let inbox = data_dir(&app).join("inbox");
    fs::create_dir_all(&inbox).map_err(|e| e.to_string())?;
    let dest = inbox.join(&filename);
    fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().to_string())
}

// ─── ファイルI/O ─────────────────────────────────────────────────────────────

/// 任意のファイルをバイト列として返す（PDF等のパイプライン読み込み用）
#[tauri::command]
async fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| format!("read_file_bytes: {e}"))
}

/// ONNXモデルをResourcesディレクトリから読み込みバイナリで返す
/// WKWebViewのWKURLSchemeHandlerはWorkerからの大ファイルfetchをブロックするため
/// IPC経由でメインスレッドに転送し、postMessageでWorkerに渡す
#[tauri::command]
async fn read_model_file(app: AppHandle, name: String) -> Result<Response, String> {
    if name.contains('/') || name.contains('\\') || name.contains("..") {
        return Err("Invalid model name".to_string());
    }
    let path = app.path()
        .resource_dir()
        .map_err(|e| format!("resource_dir: {e}"))?
        .join("models")
        .join(&name);
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|e| format!("read_model_file {name}: {e}"))?;
    Ok(Response::new(bytes))
}

// ─── 出力ライター ────────────────────────────────────────────────────────────

#[tauri::command]
async fn append_output_record(
    app: AppHandle,
    file: String,
    record: serde_json::Value,
    output_dir: Option<String>,
) -> Result<(), String> {
    let dir = match output_dir.as_deref() {
        Some(d) if !d.is_empty() => PathBuf::from(d),
        _ => data_dir(&app).join("output"),
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&file);
    let line = serde_json::to_string(&record).map_err(|e| e.to_string())?;
    let mut content = if path.exists() {
        fs::read_to_string(&path).map_err(|e| e.to_string())?
    } else {
        String::new()
    };
    if !content.is_empty() && !content.ends_with('\n') {
        content.push('\n');
    }
    content.push_str(&line);
    content.push('\n');
    fs::write(&path, content).map_err(|e| e.to_string())
}

/// 指定 book_id のレコードを削除してから新レコードを末尾に書き込む（上書きupsert）
#[tauri::command]
async fn upsert_output_records(
    app: AppHandle,
    file: String,
    book_id: String,
    records: Vec<serde_json::Value>,
    output_dir: Option<String>,
) -> Result<(), String> {
    let dir = match output_dir.as_deref() {
        Some(d) if !d.is_empty() => PathBuf::from(d),
        _ => data_dir(&app).join("output"),
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&file);

    let existing = if path.exists() {
        fs::read_to_string(&path).map_err(|e| e.to_string())?
    } else {
        String::new()
    };

    let mut lines: Vec<String> = existing
        .lines()
        .filter(|line| {
            if line.trim().is_empty() {
                return false;
            }
            serde_json::from_str::<serde_json::Value>(line)
                .ok()
                .and_then(|v| {
                    v.get("book_id")
                        .and_then(|id| id.as_str())
                        .map(|id| id != book_id)
                })
                .unwrap_or(true)
        })
        .map(|s| s.to_string())
        .collect();

    for record in &records {
        lines.push(serde_json::to_string(record).map_err(|e| e.to_string())?);
    }

    let content = if lines.is_empty() {
        String::new()
    } else {
        lines.join("\n") + "\n"
    };
    fs::write(&path, content).map_err(|e| e.to_string())
}

#[tauri::command]
async fn read_output_file(app: AppHandle, file: String, output_dir: Option<String>) -> Result<String, String> {
    let dir = match output_dir.as_deref() {
        Some(d) if !d.is_empty() => PathBuf::from(d),
        _ => data_dir(&app).join("output"),
    };
    let path = dir.join(&file);
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// 目次PDFを output_dir/toc_pdf/{book_id}.pdf に書き込む（1書籍1ファイル）
#[tauri::command]
async fn write_output_pdf(
    app: AppHandle,
    book_id: String,
    bytes: Vec<u8>,
    output_dir: Option<String>,
) -> Result<String, String> {
    validate_path_id("book_id", &book_id)?;
    let dir = match output_dir.as_deref() {
        Some(d) if !d.is_empty() => PathBuf::from(d),
        _ => data_dir(&app).join("output"),
    };
    let pdf_dir = dir.join("toc_pdf");
    fs::create_dir_all(&pdf_dir).map_err(|e| e.to_string())?;
    let path = pdf_dir.join(format!("{book_id}.pdf"));
    fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// プレーンテキストを1行追記し、書き込んだファイルの絶対パスを返す
/// append_output_record は JSON 専用のため、ログ行の追記にはこちらを使う
#[tauri::command]
async fn append_output_text(
    app: AppHandle,
    file: String,
    text: String,
    output_dir: Option<String>,
) -> Result<String, String> {
    if file.contains('/') || file.contains('\\') || file.contains("..") {
        return Err("Invalid file name".to_string());
    }
    let dir = match output_dir.as_deref() {
        Some(d) if !d.is_empty() => PathBuf::from(d),
        _ => data_dir(&app).join("output"),
    };
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(&file);

    // 末尾の改行を1つに正規化（呼び出し側が改行付きで渡しても空行を作らない）
    let line = format!("{}\n", text.trim_end_matches('\n'));

    let mut f = OpenOptions::new()
        .append(true)
        .create(true)
        .open(&path)
        .map_err(|e| format!("append_output_text open: {e}"))?;
    f.write_all(line.as_bytes())
        .map_err(|e| format!("append_output_text write: {e}"))?;

    Ok(path.to_string_lossy().to_string())
}

// ─── エントリポイント ────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            let data = app.path().app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .join("data");
            for sub in &["inbox", "work", "output", "done"] {
                let _ = fs::create_dir_all(data.join(sub));
            }
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_default_output_dir,
            http_get,
            download_pdf,
            read_file_bytes,
            list_inbox,
            list_books,
            get_or_create_book,
            set_book_status,
            read_stage_json,
            write_stage_json,
            move_to_done,
            delete_book,
            ollama_chat,
            ollama_embed,
            append_output_record,
            upsert_output_records,
            read_output_file,
            write_output_pdf,
            append_output_text,
            read_model_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod path_id_tests {
    use super::validate_path_id;

    #[test]
    fn accepts_mms_ids_and_stage_names() {
        assert!(validate_path_id("book_id", "99118253066005508").is_ok());
        assert!(validate_path_id("stage", "ocr_meta").is_ok());
        assert!(validate_path_id("stage", "sru-meta_2").is_ok());
    }

    #[test]
    fn rejects_traversal_and_separators() {
        for bad in ["", "..", "../etc", "a/b", "a\\b", "a.b", "x y", "国"] {
            assert!(validate_path_id("book_id", bad).is_err(), "{bad:?} should be rejected");
        }
        assert!(validate_path_id("book_id", &"9".repeat(129)).is_err());
    }
}

#[cfg(test)]
mod l2_normalize_tests {
    use super::l2_normalize;

    fn norm(v: &[f32]) -> f64 {
        v.iter().map(|&x| (x as f64) * (x as f64)).sum::<f64>().sqrt()
    }

    #[test]
    fn normalizes_3_4_to_0_6_0_8() {
        let r = l2_normalize(vec![3.0, 4.0]);
        assert!((r[0] - 0.6).abs() < 1e-6);
        assert!((r[1] - 0.8).abs() < 1e-6);
    }

    #[test]
    fn result_has_unit_norm() {
        let v: Vec<f32> = (0..1024).map(|i| ((i as f32) * 0.37).sin() * 25.0 + 1.5).collect();
        assert!((norm(&l2_normalize(v)) - 1.0).abs() < 1e-5);
    }

    #[test]
    fn zero_vector_stays_zero() {
        assert_eq!(l2_normalize(vec![0.0, 0.0, 0.0]), vec![0.0, 0.0, 0.0]);
    }

    #[test]
    fn already_normalized_is_unchanged() {
        let v = vec![0.6_f32, 0.8];
        let r = l2_normalize(v.clone());
        for (a, b) in v.iter().zip(r.iter()) {
            assert!((a - b).abs() < 1e-6);
        }
    }
}
