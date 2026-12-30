#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod data_location;
mod model_keys;
mod plugin_secrets;
use serde_json::{json, Value};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{atomic::{AtomicBool, Ordering}, mpsc, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;

type Work = (Value, mpsc::Sender<Value>);

// One pipe owner per child. Even a blocked write or read cannot trap the
// dispatch thread: abandoning a reply disconnects this generation permanently.
fn serve_pipe(mut input: ChildStdin, mut output: BufReader<ChildStdout>, requests: mpsc::Receiver<Work>) {
    for (request, reply) in requests {
        if serde_json::to_writer(&mut input, &request).is_err()
            || input.write_all(b"\n").and_then(|_| input.flush()).is_err()
        {
            return;
        }
        let mut line = String::new();
        if output.read_line(&mut line).is_err() || !line.ends_with('\n') {
            return;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else { return };
        if !value["ok"].is_boolean() || reply.send(value).is_err() {
            return;
        }
    }
}

fn operation_timeout(request: &Value) -> Duration {
    Duration::from_secs(match request["operation"].as_str() {
        Some("editor-close") => 5,
        Some("stop") => 15,
        Some("start") => 90, // Host startup has its own 60 s readiness deadline.
        Some("load" | "tree-backup" | "tree-restore" | "story-export" | "story-import") => 300,
        _ => 60,
    })
}

struct Bridge {
    disconnected: bool,
    root: std::path::PathBuf,
    child: Child,
    requests: mpsc::Sender<Work>,
    exiting: Arc<AtomicBool>,
    #[cfg(windows)]
    job: isize,
}
impl Bridge {
    fn start(app: &tauri::AppHandle) -> Result<Self, String> {
        let executable = std::env::current_exe().map_err(|_| "无法定位 Launcher。")?;
        let folder = executable.parent().ok_or("无法定位运行目录。")?;
        let portable = folder.join("runtime");
        let root = std::env::var_os("PERSPECTRA_LAUNCHER_DATA_DIR")
            .map(std::path::PathBuf::from).map(Ok)
            .unwrap_or_else(|| {
                // The portable package keeps its data beside the program instead of the user's AppData.
                let fallback = if portable.is_dir() { folder.join("data") } else { app.path().app_data_dir().map_err(|e| e.to_string())? };
                let config = app.path().app_config_dir().map_err(|e| e.to_string())?.join("launcher-location.json");
                data_location::load(&config, &fallback)
            })
            .map_err(|error| format!("无法取得本地数据目录：{error}"))?;
        let mut command;
        if portable.is_dir() {
            if !portable.join("node.exe").is_file() || !portable.join("launcher.mjs").is_file()
                || !portable.join("playtest.mjs").is_file()
                || !portable.join("memory-core/node/core-worker.mjs").is_file()
                || !portable.join("node_modules/onnxruntime-node/package.json").is_file()
                || !portable.join("node_modules/onnxruntime-common/package.json").is_file()
                || !portable.join("node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node").is_file()
                || !portable.join("node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll").is_file()
                || !portable.join("models/e5-small").is_dir() {
                return Err("便携包运行文件缺失，请重新完整解压测试包。".into());
            }
            command = Command::new(portable.join("node.exe"));
            command.current_dir(&portable).arg(portable.join("launcher.mjs"));
            command.env("PERSPECTRA_RUNTIME_ROOT", &portable)
                .env("HCW_HINDSIGHT_ONNX_DIR", portable.join("models/e5-small"))
                .env("HCW_HINDSIGHT_CACHE_DIR", root.join("memory-cache"))
                .env_remove("HCW_HINDSIGHT_PYTHON");
        } else if cfg!(debug_assertions) {
            let repository = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
            command = Command::new("node");
            command.current_dir(repository).args(["--import", "tsx", "apps/launcher/backend/entry.ts"])
                .env_remove("PERSPECTRA_RUNTIME_ROOT");
        } else {
            return Err("便携包 runtime 目录缺失，请完整解压后启动。".into());
        }
        command.arg(&root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .map_err(|_| "无法启动本机运行时；请检查便携包是否完整或开发依赖是否可用。")?;
        #[cfg(windows)]
        let job = {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Foundation::CloseHandle;
            use windows_sys::Win32::System::JobObjects::*;
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                if handle.is_null()
                    || SetInformationJobObject(
                        handle,
                        JobObjectExtendedLimitInformation,
                        &limits as *const _ as *const _,
                        std::mem::size_of_val(&limits) as u32,
                    ) == 0
                    || AssignProcessToJobObject(handle, child.as_raw_handle() as _) == 0
                {
                    child.kill().ok();
                    child.wait().ok();
                    if !handle.is_null() {
                        CloseHandle(handle);
                    }
                    return Err("无法建立 Core 子进程清理边界。".into());
                }
                handle as isize
            }
        };
        let input = child.stdin.take().ok_or("无法打开 Core 输入。")?;
        let output = BufReader::new(child.stdout.take().ok_or("无法打开 Core 输出。")?);
        let (requests, receiver) = mpsc::channel();
        let bridge = Self {
            disconnected: false,
            root,
            child,
            requests,
            exiting: app.state::<Core>().exiting.clone(),
            #[cfg(windows)]
            job,
        };
        std::thread::Builder::new().name("launcher-pipe".into())
            .spawn(move || serve_pipe(input, output, receiver))
            .map_err(|_| "无法启动 Core 通信线程。")?;
        Ok(bridge)
    }
    fn request(&mut self, request: Value) -> Result<Value, String> {
        self.exchange(request, false)
    }

    fn exchange(&mut self, request: Value, closing: bool) -> Result<Value, String> {
        if self.disconnected {
            return Err("Core 已断开，请重新连接后核对进度。".into());
        }
        if !closing && self.exiting.load(Ordering::Acquire) {
            return Err("Launcher 正在退出。".into());
        }
        const LOST: &str = "Core 通信中断，操作结果未知。请重新连接后核对进度，勿重复提交。";
        let deadline = Instant::now() + operation_timeout(&request);
        let (tx, rx) = mpsc::channel();
        self.disconnected = true;
        self.requests.send((request, tx)).map_err(|_| LOST)?;
        let reply = loop {
            if !closing && self.exiting.load(Ordering::Acquire) {
                return Err(LOST.into());
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("Core 响应超时，操作结果未知。请重新连接后核对进度，勿重复提交。".into());
            }
            match rx.recv_timeout(remaining.min(Duration::from_millis(100))) {
                Ok(value) => break value,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => return Err(LOST.into()),
            }
        };
        self.disconnected = false;
        if reply["ok"] != true {
            return Err(reply["error"].as_str().unwrap_or("本机操作失败。").into());
        }
        Ok(reply["result"].clone())
    }
}
impl Drop for Bridge {
    fn drop(&mut self) {
        if self.child.kill().is_ok() {
            self.child.wait().ok();
        } else {
            self.child.try_wait().ok();
        }
        #[cfg(windows)]
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.job as _);
        }
    }
}
#[derive(Default)]
struct Core {
    bridge: Mutex<Option<Bridge>>,
    exiting: Arc<AtomicBool>,
}
#[tauri::command]
async fn launcher_request(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    request: Value,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("操作仅在 Launcher 窗口可用。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Core>();
        let mut bridge = state.bridge.lock().map_err(|_| "Core 进程状态异常。")?;
        if state.exiting.load(Ordering::Acquire) {
            return Err("Launcher 正在退出。".into());
        }
        if let Some(core) = bridge.as_mut() {
            if core.disconnected || core.child.try_wait().map_err(|_| "无法检查后台进程。")?.is_some() {
                *bridge = None;
            }
        }
        if bridge.is_none() {
            *bridge = Some(Bridge::start(&app)?);
        }
        let core = bridge.as_mut().unwrap();
        let response = (|| {
        if matches!(request["operation"].as_str(), Some("data-location" | "data-location-save" | "data-folder-open")) {
            let config = app.path().app_config_dir().map_err(|_| "无法取得设置目录。")?.join("launcher-location.json");
            let locked = std::env::var_os("PERSPECTRA_LAUNCHER_DATA_DIR").is_some();
            if request["operation"] == "data-location-save" {
                if locked { return Err("数据目录由环境变量指定，请修改环境变量后重启。".into()); }
                if core.request(json!({"operation":"snapshot"}))?["core"]["state"] == "running" {
                    return Err("请先停止游戏再更改数据目录。".into());
                }
                let directory = request["directory"].as_str().ok_or("请选择数据目录。")?;
                data_location::save(&config, std::path::Path::new(directory), &core.root)?;
            }
            if request["operation"] == "data-folder-open" {
                let folder = match request["folder"].as_str() {
                    Some("root") => core.root.clone(),
                    Some("instances") => core.root.join("instances"),
                    _ => return Err("不支持的数据目录。".into()),
                };
                if !folder.is_dir() { return Err("此目录尚未创建，首次游玩后会自动生成。".into()); }
                #[cfg(windows)]
                Command::new("explorer.exe").arg(&folder).creation_flags(0x08000000)
                    .spawn().map_err(|_| "打开文件夹失败。")?;
            }
            let next = if locked { core.root.clone() } else { data_location::load(&config, &core.root)? };
            return Ok(json!({"current":core.root,"next":next,"locked":locked}));
        }
        if request["operation"] == "editor-prepare" {
            // Bring model selection and any launch failure back to the user, even when minimized.
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        let result = dispatch_with_store(core, request.clone(), plugin_secrets::get, plugin_secrets::set)?;
        if request["operation"] == "open" || request["operation"] == "open-creator" || request["operation"] == "editor-open" {
            let url = result["url"].as_str().ok_or("游戏地址无效。")?;
            let path = if request["operation"] == "open-creator" { "/creator/" } else if request["operation"] == "editor-open" { "/editor/" } else { "/" };
            validated_local_url(url, path)?;
            #[cfg(windows)]
            {
                Command::new("rundll32.exe")
                    .args(["url.dll,FileProtocolHandler", url])
                    .creation_flags(0x08000000)
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()
                    .map_err(|_| "默认浏览器打开失败。")?;
            }
            #[cfg(not(windows))]
            return Err("本轮仅接通 Windows 浏览器打开。".into());
            return Ok(json!({ "opened": true }));
        }
        Ok(result)
        })();
        // 通信中断后销毁旧进程。下一次请求会重建连接，避免重放可能已提交的操作。
        if core.disconnected {
            *bridge = None;
        }
        response
    })
    .await
    .map_err(|_| "本机操作执行失败。")?
}

fn dispatch_with_store(
    core: &mut Bridge,
    mut request: Value,
    lookup: impl Fn(&str, &str) -> Option<String>,
    store: impl Fn(&str, &str, &str) -> Result<(), String>,
) -> Result<Value, String> {
    // A stored key must not follow its connection to another host; read the old address first.
    let previous_endpoint = if request["operation"] == "connection-save" {
        let snapshot = core.request(json!({"operation":"snapshot"}))?;
        let id = request["connection"]["id"].as_str().unwrap_or_default().to_string();
        snapshot["connections"].as_array().and_then(|list| list.iter().find(|c| c["id"] == id.as_str()))
            .and_then(|c| c["endpoint"].as_str().map(String::from))
    } else { None };
    // Reconcile any previous unknown outcome against the newly opened Core before
    // handing out or changing a plugin slot. Never resend the original operation.
    let changing = request["operation"] == "preferences" && request["hostPlugins"].is_array();
    let uses_slots = matches!(request["operation"].as_str(),
        Some("start" | "plugin-secret-set" | "plugin-secret-status"));
    let pending = (changing || uses_slots) && plugin_secrets::pending(&core.root)?;
    let cleanup = if pending || changing {
        let current = core.request(json!({"operation":"snapshot"}))?;
        if pending {
            plugin_secrets::reconcile(&core.root, &current, &store)?;
        }
        changing && plugin_secrets::prepare(&core.root, &current, &request["hostPlugins"])?
    } else { false };
    match request["operation"].as_str() {
        Some("plugin-secret-set") => {
            let plugin = request["pluginId"].as_str().ok_or("插件标识无效。")?;
            let field = request["field"].as_str().ok_or("插件密钥标识无效。")?;
            let value = request["value"].as_str().ok_or("插件密钥无效。")?;
            if !value.is_empty() {
                let current = core.request(json!({"operation":"snapshot"}))?;
                plugin_secrets::record_slot(&core.root, &current, plugin, field)?;
            }
            store(plugin, field, value)?;
            return Ok(json!({ "saved": true }));
        }
        Some("plugin-secret-status") => {
            let plugin = request["pluginId"].as_str().ok_or("插件标识无效。")?;
            let fields = request["fields"].as_array().ok_or("插件密钥标识无效。")?;
            let stored: Vec<&str> = fields.iter().filter_map(Value::as_str).filter(|field| lookup(plugin, field).is_some()).collect();
            return Ok(json!({ "stored": stored }));
        }
        Some("connection-key-set") => {
            let id = request["connectionId"].as_str().ok_or("连接标识无效。")?;
            let key = request["apiKey"].as_str().ok_or("API Key 无效。")?;
            model_keys::set(id, key)?;
            return Ok(json!({ "saved": true }));
        }
        Some("connection-key-status") => {
            let ids = request["connectionIds"].as_array().ok_or("连接标识无效。")?;
            let stored: Vec<&str> = ids.iter().filter_map(Value::as_str).filter(|id| model_keys::get(id).is_some()).collect();
            return Ok(json!({ "stored": stored }));
        }
        Some("list-models" | "test-model") => {
            let ids: Vec<String> = request["connectionId"].as_str().map(|id| vec![id.to_string()]).unwrap_or_default();
            model_keys::inject(&mut request, &ids, model_keys::get);
        }
        Some("start") => {
            let snapshot = core.request(json!({"operation":"snapshot"}))?;
            let ids: Vec<String> = snapshot["connections"].as_array().map(|list| list.iter().filter_map(|c| c["id"].as_str().map(String::from)).collect()).unwrap_or_default();
            model_keys::inject(&mut request, &ids, model_keys::get);
            plugin_secrets::inject(&mut request, Some(&snapshot), lookup);
        }
        _ => model_keys::inject(&mut request, &[], |_| None),
    }
    if request["operation"] != "start" {
        plugin_secrets::inject(&mut request, None, |_, _| None);
    }
    let result = core.request(request.clone())?;
    if let (Some(old), Some(id)) = (previous_endpoint, request["connection"]["id"].as_str()) {
        let saved = result["connections"].as_array().and_then(|list| list.iter().find(|c| c["id"] == id)).and_then(|c| c["endpoint"].as_str());
        if saved.is_some_and(|new| !model_keys::same_origin(&old, new)) {
            model_keys::remove(id);
        }
    }
    if cleanup {
        plugin_secrets::reconcile(&core.root, &result, &store)
            .map_err(|_| "设置已保存，但旧插件的密钥尚待清理。请检查本机凭据管理器。")?;
    }
    if request["operation"] == "connection-remove" {
        if let Some(id) = request["connectionId"].as_str() {
            model_keys::remove(id);
        }
    }
    Ok(result)
}

fn validated_local_url(url: &str, path: &str) -> Result<(), String> {
    let invalid = || "游戏地址无效。".to_string();
    if !matches!(path, "/" | "/creator/" | "/editor/") { return Err(invalid()); }
    let suffix = format!("{path}#token=");
    let (base, token) = url.split_once(&suffix).ok_or_else(invalid)?;
    let port = base.strip_prefix("http://127.0.0.1:").ok_or_else(invalid)?;
    if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit())
        || port.parse::<u16>().ok().filter(|p| *p > 0).is_none()
        || token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid());
    }
    Ok(())
}

#[cfg(test)]
mod local_url_tests {
    use super::validated_local_url;
    #[test]
    fn allows_only_the_requested_host_page_and_loopback_port() {
        let token = "a".repeat(64);
        for path in ["/", "/creator/", "/editor/"] {
            for port in ["1", "65535"] {
                assert!(validated_local_url(&format!("http://127.0.0.1:{port}{path}#token={token}"), path).is_ok());
            }
            for base in ["https://127.0.0.1:1", "http://localhost:1", "http://127.0.0.1:0", "http://127.0.0.1:65536", "http://127.0.0.1:+1", "http://127.0.0.1:1@evil.test", "http://127.0.0.1:1/extra"] {
                assert!(validated_local_url(&format!("{base}{path}#token={token}"), path).is_err());
            }
            for bad_token in ["a".repeat(63), "g".repeat(64), format!("{token}&extra=1")] {
                assert!(validated_local_url(&format!("http://127.0.0.1:1{path}#token={bad_token}"), path).is_err());
            }
        }
        assert!(validated_local_url(&format!("http://127.0.0.1:1/creator/#token={token}"), "/").is_err());
        assert!(validated_local_url(&format!("http://127.0.0.1:1/#token={token}"), "/creator/").is_err());
        assert!(validated_local_url(&format!("http://127.0.0.1:1/creator/#token={token}"), "/lens/").is_err());
    }
}

// 与 style.css 的 --launcher-inset 一致。阴影留白固定，只等比缩小中间的 1280 × 760 内容区。
fn fit_launcher(width: f64, height: f64, area: tauri::LogicalSize<f64>) -> tauri::LogicalSize<f64> {
    let margin = 2.0 * 16.0;
    let (w, h) = (width - margin, height - margin);
    let scale = ((area.width - margin) / w).min((area.height - margin) / h).clamp(0.0, 1.0);
    tauri::LogicalSize::new(w * scale + margin, h * scale + margin)
}

#[test]
fn launcher_fits_the_work_area_without_stretching() {
    let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
    let window = &config["app"]["windows"][0];
    assert_eq!(window["decorations"], false);
    assert_eq!(window["shadow"], false);
    assert_eq!(window["transparent"], true);
    let width = window["width"].as_f64().unwrap();
    let height = window["height"].as_f64().unwrap();
    for (w, h, expected_width) in [(1920., 1080., 1280.), (1056., 768., 1024.), (1280., 602., 960.)] {
        let fitted = fit_launcher(width, height, tauri::LogicalSize::new(w, h));
        assert_eq!(fitted.width - 32., expected_width);
        assert_eq!(fitted.height - 32., expected_width * 19. / 32.);
    }
}

fn main() {
    if let Ok(executable) = std::env::current_exe() {
        if let Some(folder) = executable.parent() {
            let webview = folder.join("runtime/webview2");
            if webview.join("msedgewebview2.exe").is_file() {
                std::env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", webview);
            }
        }
    }
    tauri::Builder::default()
        .manage(Core::default())
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Some(monitor) = window.current_monitor()? {
                    let config = &app.config().app.windows[0];
                    let area = monitor.work_area().size.to_logical::<f64>(monitor.scale_factor());
                    if area.width < config.width || area.height < config.height {
                        window.set_size(fit_launcher(config.width, config.height, area))?;
                        window.center()?;
                    }
                }
            }
            Ok(())
        })
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![launcher_request])
        .build(tauri::generate_context!())
        .expect("Unable to start Perspectra Launcher")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app.state::<Core>();
                // Wake any in-flight exchange before waiting for the process lock.
                state.exiting.store(true, Ordering::Release);
                if let Ok(mut bridge) = state.bridge.lock() {
                    if let Some(core) = bridge.as_mut() {
                        core.exchange(json!({"operation":"editor-close"}), true).ok();
                        core.exchange(json!({"operation":"stop"}), true).ok();
                    }
                    *bridge = None;
                };
            }
        });
}

#[cfg(test)]
mod bridge_timeout_tests {
    use super::*;

    fn fixture(reply: &str) -> Bridge {
        let mut command = Command::new("node");
        command.args(["-e", reply])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command.spawn().unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        let (requests, receiver) = mpsc::channel();
        std::thread::spawn(move || serve_pipe(input, output, receiver));
        Bridge {
            disconnected: false,
            root: std::path::PathBuf::new(),
            child,
            requests,
            exiting: Arc::default(),
            #[cfg(windows)]
            job: unsafe {
                windows_sys::Win32::System::JobObjects::CreateJobObjectW(std::ptr::null(), std::ptr::null()) as isize
            },
        }
    }

    #[test]
    fn a_late_editor_close_reply_cannot_report_success_or_serve_a_later_request() {
        let mut bridge = fixture(r#"process.stdin.once('data', () => {
            setTimeout(() => console.log(JSON.stringify({ok:true,result:"late"})), 8000)
        })"#);
        let result = bridge.request(json!({"operation": "editor-close"}));
        assert!(result.unwrap_err().contains("结果未知"));
        assert!(bridge.disconnected);
        assert!(bridge.request(json!({"operation":"snapshot"})).unwrap_err().contains("已断开"));
    }

    #[test]
    fn shutdown_interrupts_a_pending_exchange_before_the_lock_is_taken() {
        let mut bridge = fixture("process.stdin.once('data', () => setTimeout(() => process.exit(0), 8000))");
        let exiting = bridge.exiting.clone();
        // Keep the reply sender alive without answering, after dispatch is certain.
        let (pipe, queued) = mpsc::channel();
        bridge.requests = pipe;
        let (tx, rx) = mpsc::channel();
        let pending = std::thread::spawn(move || {
            let result = bridge.request(json!({"operation":"load"}));
            tx.send(result).ok();
        });
        let (_request, _reply) = queued.recv_timeout(Duration::from_secs(2)).unwrap();
        exiting.store(true, Ordering::Release);
        let result = rx.recv_timeout(Duration::from_secs(2)).expect("exit still waiting for child IPC");
        assert!(result.unwrap_err().contains("结果未知"));
        pending.join().unwrap();
    }

    #[test]
    fn a_normal_operation_failure_keeps_the_pipe_usable() {
        let mut bridge = fixture(r#"const lines = require('readline').createInterface({ input: process.stdin })
            lines.on('line', line => {
                console.log(JSON.stringify(JSON.parse(line).operation === 'load'
                    ? {ok:false,error:'invalid fixture'}
                    : {ok:true,result:'active'}))
            })"#);
        assert_eq!(bridge.request(json!({"operation":"load"})).unwrap_err(), "invalid fixture");
        assert_eq!(bridge.request(json!({"operation":"snapshot"})).unwrap(), "active");
        assert!(!bridge.disconnected);
    }

    // No real keyring or launcher data. Two IPC generations share only an isolated
    // settings file. The first loses its reply either side of the durable update.
    fn check_installation_change(commit: bool, lost: bool, retry_cleanup: bool) {
        check_manifest_change(commit,lost,retry_cleanup,false)
    }

    fn check_manifest_change(commit: bool, lost: bool, retry_cleanup: bool, missing: bool) {
        use std::cell::Cell;
        let root = std::env::temp_dir().join(format!("perspectra-plugin-test-{}-{}",
            std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir(&root).unwrap();
        let path = root.join("settings.json");
        let snapshot = json!({
            "connections": [],
            "preferences": {"hostPlugins":[{"id":"fixture","path":"a.mjs","enabled":true,"nativeAllowed":true}]},
            "pluginManifests": {"fixture":{"manifest":{"config":{"token":{"secret":true}}}}},
            "changes":0
        });
        std::fs::write(&path, snapshot.to_string()).unwrap();
        let script = r#"
          const fs=require('fs'), file=FILE;
          const lines=require('readline').createInterface({input:process.stdin});
          lines.on('line', line=>{
            const req=JSON.parse(line), current=JSON.parse(fs.readFileSync(file,'utf8'));
            if(req.operation==='preferences'){
              if(COMMIT){
                const previous=current.preferences.hostPlugins[0];
                current.preferences.hostPlugins=req.hostPlugins.map(p=>p.path===previous?.path?p:{...p,enabled:false,nativeAllowed:false});
                if (current.preferences.hostPlugins[0].path === 'b.mjs')
                  current.pluginManifests={fixture:{manifest:{config:{token:{secret:true}}}}};
                current.changes++;
                fs.writeFileSync(file,JSON.stringify(current));
              }
              if(LOST && current.changes <= 1) process.exit(0);
            }
            const result=req.operation==='start'?{received:!!req.pluginSecrets}:current;
            console.log(JSON.stringify({ok:true,result}));
          })
        "#.replace("FILE",&json!(path).to_string()).replace("COMMIT",&commit.to_string()).replace("LOST",&lost.to_string());
        let open = || {
            let mut bridge = fixture(&script);
            bridge.root = root.clone();
            bridge
        };
        let saved = Cell::new(!missing);
        let locked = Cell::new(retry_cleanup);
        let dispatch = |bridge: &mut Bridge, req| dispatch_with_store(bridge, req, |id, name| {
            assert_eq!((id, name), ("fixture", "token"));
            saved.get().then(|| "synthetic-test-value".into())
        }, |id, name, value| {
            if !value.is_empty() {
                assert!(missing);
                assert_eq!((id, name, value), ("fixture", "token", "synthetic-test-value"));
                saved.set(true);
                return Ok(());
            }
            assert_eq!((id, name, value), ("fixture", "token", ""));
            if locked.get() { return Err("fixture unavailable".into()); }
            saved.set(false);
            Ok(())
        });
        if missing {
            let mut owner = open();
            dispatch(&mut owner, json!({"operation":"plugin-secret-set","pluginId":"fixture",
                "field":"token","value":"synthetic-test-value"})).unwrap();
            assert!(saved.get());
            drop(owner);
            let mut moved = snapshot.clone();
            moved["pluginManifests"] = json!({"fixture":{"missing":true}});
            std::fs::write(&path, moved.to_string()).unwrap();
            for entry in std::fs::read_dir(&root).unwrap() {
                assert!(!std::fs::read_to_string(entry.unwrap().path()).unwrap().contains("synthetic-test-value"));
            }
        }
        let mut first = open();
        let response=dispatch(&mut first, json!({"operation":"preferences","largeText":false,"theme":"system",
            "hostPlugins":[{"id":"fixture","path":"b.mjs","enabled":true,"nativeAllowed":true}]}));
        if lost {
            assert!(response.unwrap_err().contains("结果未知"));
            assert!(first.disconnected);
        } else {
            response.unwrap();
        }
        drop(first);
        if lost {
            assert!(saved.get());
            let bytes = std::fs::read(root.join("plugin-cleanup.pending.json")).unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), json!([["fixture","a.mjs",["token"]]]));
            // An incomplete snapshot is not proof that the installation was removed.
            assert!(plugin_secrets::reconcile(&root, &json!({"preferences":{}}),
                &|_,_,_| panic!("unexpected cleanup")).is_err());
            assert!(plugin_secrets::pending(&root).unwrap());
        }
        let status=json!({"operation":"plugin-secret-status","pluginId":"fixture","fields":["token"]});
        if retry_cleanup {
            let mut unavailable=open();
            assert!(dispatch(&mut unavailable, status.clone()).is_err());
            assert!(dispatch(&mut unavailable, json!({"operation":"start"})).is_err());
            assert!(saved.get());
            locked.set(false);
        }
        let mut second=open();
        let visible = dispatch(&mut second,status).unwrap();
        let recovered: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(recovered["changes"], if commit {1} else {0});
        if commit {
            assert_eq!(recovered["preferences"]["hostPlugins"][0]["enabled"],false);
            // The user explicitly approves the new installation after restarting.
            dispatch(&mut second,json!({"operation":"preferences","largeText":false,"theme":"system",
                "hostPlugins":[{"id":"fixture","path":"b.mjs","enabled":true,"nativeAllowed":true}]})).unwrap();
        }
        let launched=dispatch(&mut second,json!({"operation":"start"})).unwrap();
        let state: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        drop(second);
        assert_eq!(state["changes"], if commit {2} else {0});
        assert_eq!(state["preferences"]["hostPlugins"][0]["enabled"],true);
        assert_eq!(visible["stored"], if commit {json!([])} else {json!(["token"])});
        assert_eq!(launched["received"], !commit);
        assert_eq!(saved.get(), !commit);
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[test]
    fn old_slot_does_not_follow_a_plugin_after_lost_preferences_reply() {
        check_installation_change(true, true, false);
    }

    #[test]
    fn lost_uncommitted_preferences_do_not_drop_the_original_binding() {
        check_installation_change(false, true, false);
    }

    #[test]
    fn interrupted_plugin_cleanup_is_retried_before_returning_status() {
        check_installation_change(true, true, true);
    }

    #[test]
    fn missing_original_manifest_cannot_leave_a_slot_for_a_different_installation() {
        check_manifest_change(true,false,false,true);
        check_manifest_change(true,true,false,true);
    }

    #[test]
    fn acknowledged_preferences_clear_only_the_moved_slot() {
        check_installation_change(true, false, false);
    }

    #[test]
    fn a_broken_reply_leaves_the_operation_outcome_unknown() {
        let mut bridge = fixture("process.stdin.once('data', () => process.exit(0))");
        let result = bridge.request(json!({"operation": "preferences"}));
        assert!(result.unwrap_err().contains("结果未知"));
        assert!(bridge.disconnected);
    }
}
