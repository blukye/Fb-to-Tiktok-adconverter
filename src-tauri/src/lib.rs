mod subtitles;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_shell::{process::CommandEvent, ShellExt};

#[derive(Default)]
struct Engine {
    busy: Arc<AtomicBool>,
    cancel: Arc<AtomicBool>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VideoInfo {
    path: String,
    name: String,
    duration: f64,
    width: u32,
    height: u32,
    bytes: u64,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Job {
    id: String,
    path: String,
    duration: f64,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    #[serde(default)]
    captions: Option<subtitles::Plan>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    mode: String,
    color: String,
    quality: String,
    output_dir: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    id: String,
    status: String,
    progress: f64,
    output: Option<String>,
    error: Option<String>,
}
fn emit(
    app: &AppHandle,
    id: &str,
    status: &str,
    progress: f64,
    output: Option<String>,
    error: Option<String>,
) {
    let _ = app.emit(
        "conversion-progress",
        Progress {
            id: id.into(),
            status: status.into(),
            progress,
            output,
            error,
        },
    );
}
fn validate_video(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || !p.is_file() {
        return Err("Choose a local video file that still exists.".into());
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "mp4" && ext != "mov" {
        return Err("Only .mp4 and .mov files are supported.".into());
    }
    fs::canonicalize(p).map_err(|e| e.to_string())
}
#[tauri::command]
async fn inspect_video(app: AppHandle, path: String) -> Result<VideoInfo, String> {
    let p = validate_video(&path)?;
    let output = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| e.to_string())?
        .args(["-hide_banner", "-i", p.to_str().ok_or("Invalid path")?])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&output.stderr);
    let time = Regex::new(r"Duration: (\d+):(\d+):(\d+\.\d+)").unwrap();
    let caps = time
        .captures(&text)
        .ok_or("Could not read video duration. The file may be damaged.")?;
    let duration = caps[1].parse::<f64>().unwrap_or(0.) * 3600.
        + caps[2].parse::<f64>().unwrap_or(0.) * 60.
        + caps[3].parse::<f64>().unwrap_or(0.);
    let dimensions = Regex::new(r"Video:.*? (\d{2,5})x(\d{2,5})").unwrap();
    let dims = dimensions
        .captures(&text)
        .ok_or("No readable video stream found.")?;
    if duration <= 0. {
        return Err("Video has no duration.".into());
    }
    app.asset_protocol_scope()
        .allow_file(&p)
        .map_err(|e| e.to_string())?;
    Ok(VideoInfo {
        name: p.file_name().unwrap().to_string_lossy().into(),
        bytes: fs::metadata(&p).map_err(|e| e.to_string())?.len(),
        path: p.to_string_lossy().into(),
        duration,
        width: dims[1].parse().unwrap_or(0),
        height: dims[2].parse().unwrap_or(0),
    })
}
#[tauri::command]
fn default_output(app: AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .video_dir()
        .or_else(|_| app.path().download_dir())
        .map_err(|e| e.to_string())?
        .join("AdShift");
    Ok(dir.to_string_lossy().into())
}
const FILL_FILTER: &str = "[0:v:0]scale=1080:1920:force_original_aspect_ratio=increase:force_divisible_by=2,crop=1080:1920:(iw-ow)/2:(ih-oh)/2,setsar=1[out]";

fn filter(settings: &Settings) -> String {
    if settings.mode == "fill" {
        return FILL_FILTER.into();
    }
    let foreground =
        "scale=1080:1920:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1";
    if settings.mode == "solid" {
        format!(
            "[0:v:0]{foreground},pad=1080:1920:(ow-iw)/2:(oh-ih)/2:color=0x{}[out]",
            &settings.color[1..]
        )
    } else {
        format!("[0:v:0]split=2[bg][fg];[bg]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=20:2,scale=1080:1920,setsar=1[blur];[fg]{foreground}[front];[blur][front]overlay=(W-w)/2:(H-h)/2:shortest=1[out]")
    }
}
fn reserve_output(dir: &Path, input: &str) -> Result<PathBuf, String> {
    let stem = Path::new(input)
        .file_stem()
        .ok_or("Missing filename")?
        .to_string_lossy();
    for n in 0..10000 {
        let suffix = if n == 0 {
            String::new()
        } else {
            format!("-{n}")
        };
        let p = dir.join(format!("{stem}_9x16{suffix}.mp4"));
        match fs::OpenOptions::new().write(true).create_new(true).open(&p) {
            Ok(_) => return Ok(p),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("Too many files with the same name.".into())
}
async fn convert(
    app: &AppHandle,
    job: &Job,
    settings: &Settings,
    cancel: &AtomicBool,
) -> Result<Option<String>, String> {
    validate_video(&job.path)?;
    let crf = if settings.quality == "high" {
        "18"
    } else {
        "23"
    };
    let caption_work = match job.captions.as_ref().filter(|p| p.enabled) {
        Some(plan) => Some(
            subtitles::prepare_render(
                app,
                Path::new(&job.path),
                &filter(settings),
                plan,
                job.width,
                job.height,
                None,
            )
            .await?,
        ),
        None => None,
    };
    if cancel.load(Ordering::SeqCst) {
        return Ok(None);
    }
    let output = reserve_output(Path::new(&settings.output_dir), &job.path)?;
    let graph = filter(settings);
    let filter_flag = if caption_work.is_some() {
        "-filter_complex_script"
    } else {
        "-filter_complex"
    };
    let filter_path = caption_work
        .as_ref()
        .map(|w| w.0.join("filter.ffgraph").to_string_lossy().to_string());
    let args: Vec<String> = [
        "-hide_banner",
        "-nostdin",
        "-y",
        "-i",
        &job.path,
        filter_flag,
        filter_path.as_deref().unwrap_or(&graph),
        "-map",
        "[out]",
        "-map",
        "0:a:0?",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        crf,
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        "-progress",
        "pipe:1",
        "-nostats",
        output.to_str().ok_or("Invalid output path")?,
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let spawned = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| e.to_string())
        .and_then(|cmd| {
            let cmd = if let Some(work) = &caption_work {
                cmd.current_dir(&work.0)
            } else {
                cmd
            };
            cmd.args(args).spawn().map_err(|e| e.to_string())
        });
    let (mut rx, child) = match spawned {
        Ok(v) => v,
        Err(e) => {
            let _ = fs::remove_file(&output);
            return Err(e);
        }
    };
    let mut log = String::new();
    let mut exit_code = None;
    let mut ticker = tokio::time::interval(std::time::Duration::from_millis(150));
    loop {
        tokio::select! {
            _ = ticker.tick() => {
                if cancel.load(Ordering::SeqCst) {
                    let _ = child.kill();
                    while rx.recv().await.is_some() {}
                    let _ = fs::remove_file(&output);
                    return Ok(None);
                }
            }
            event = rx.recv() => match event {
                Some(CommandEvent::Stdout(bytes)) => {
                    let line = String::from_utf8_lossy(&bytes);
                    for l in line.lines() {
                        if let Some(value) = l.strip_prefix("out_time_us=") {
                            if let Ok(us) = value.parse::<f64>() {
                                emit(app, &job.id, "converting", (us / 1_000_000. / job.duration * 100.).clamp(0., 99.9), None, None);
                            }
                        }
                    }
                }
                Some(CommandEvent::Stderr(bytes)) => { log.push_str(&String::from_utf8_lossy(&bytes)); log.push('\n'); if log.len() > 16000 { log = log.chars().skip(8000).collect(); } }
                Some(CommandEvent::Terminated(payload)) => { exit_code = payload.code; break; }
                Some(CommandEvent::Error(e)) => { log.push_str(&e); }
                None => break,
                _ => {}
            }
        }
    }
    if exit_code == Some(0) {
        Ok(Some(output.to_string_lossy().into()))
    } else {
        let _ = fs::remove_file(output);
        Err(format!(
            "FFmpeg could not convert this file. {}",
            log.lines()
                .rev()
                .take(5)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect::<Vec<_>>()
                .join(" ")
        ))
    }
}
#[tauri::command]
async fn start_batch(
    app: AppHandle,
    engine: State<'_, Engine>,
    jobs: Vec<Job>,
    settings: Settings,
) -> Result<(), String> {
    if jobs.is_empty() {
        return Err("Add a video first.".into());
    }
    if !["blur", "solid", "fill"].contains(&settings.mode.as_str())
        || !["standard", "high"].contains(&settings.quality.as_str())
        || !Regex::new(r"^#[0-9a-fA-F]{6}$")
            .unwrap()
            .is_match(&settings.color)
    {
        return Err("Invalid export settings.".into());
    }
    if !Path::new(&settings.output_dir).is_absolute() {
        return Err("Choose an output folder.".into());
    }
    for job in &jobs {
        validate_video(&job.path)?;
        if let Some(plan) = &job.captions {
            subtitles::validate(plan, job.duration, job.width, job.height)?;
        }
        if !job.duration.is_finite() || job.duration <= 0. {
            return Err("Invalid video duration.".into());
        }
    }
    fs::create_dir_all(&settings.output_dir)
        .map_err(|e| format!("Cannot create output folder: {e}"))?;
    engine
        .busy
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "A batch is already running.")?;
    engine.cancel.store(false, Ordering::SeqCst);
    let busy = engine.busy.clone();
    let cancel = engine.cancel.clone();
    tauri::async_runtime::spawn(async move {
        for job in jobs {
            if cancel.load(Ordering::SeqCst) {
                emit(&app, &job.id, "cancelled", 0., None, None);
                continue;
            }
            emit(&app, &job.id, "converting", 0., None, None);
            match convert(&app, &job, &settings, &cancel).await {
                Ok(Some(path)) => emit(&app, &job.id, "done", 100., Some(path), None),
                Ok(None) => emit(&app, &job.id, "cancelled", 0., None, None),
                Err(e) => emit(&app, &job.id, "error", 0., None, Some(e)),
            }
        }
        busy.store(false, Ordering::SeqCst);
        let _ = app.emit("batch-finished", ());
    });
    Ok(())
}
#[tauri::command]
fn cancel_batch(engine: State<'_, Engine>) {
    engine.cancel.store(true, Ordering::SeqCst);
}
#[tauri::command]
async fn open_folder(app: AppHandle, path: String) -> Result<(), String> {
    if !Path::new(&path).is_dir() {
        return Err("The folder does not exist yet. Export a video first.".into());
    }
    #[cfg(target_os = "macos")]
    let cmd = "open";
    #[cfg(target_os = "windows")]
    let cmd = "explorer";
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let cmd = "xdg-open";
    app.shell()
        .command(cmd)
        .arg(path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(Engine::default())
        .setup(|app| {
            let window = app.get_webview_window("main").unwrap();
            #[cfg(target_os = "macos")]
            let _ = window_vibrancy::apply_vibrancy(
                &window,
                window_vibrancy::NSVisualEffectMaterial::HudWindow,
                None,
                Some(18.),
            );
            #[cfg(target_os = "windows")]
            if window_vibrancy::apply_mica(&window, Some(false)).is_err() {
                let _ = window_vibrancy::apply_acrylic(&window, Some((237, 240, 235, 220)));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            inspect_video,
            default_output,
            start_batch,
            cancel_batch,
            open_folder,
            subtitles::subtitle_frames,
            subtitles::subtitle_preview
        ])
        .run(tauri::generate_context!())
        .expect("Error running AdShift");
}

#[cfg(test)]
mod tests {
    use super::*;
    fn settings(mode: &str) -> Settings {
        Settings {
            mode: mode.into(),
            color: "#edf0eb".into(),
            quality: "standard".into(),
            output_dir: String::new(),
        }
    }
    #[test]
    fn filters_keep_foreground_inside_frame() {
        let blur = filter(&settings("blur"));
        assert!(blur.contains("force_original_aspect_ratio=decrease"));
        assert!(blur.contains("overlay=(W-w)/2:(H-h)/2"));
        assert!(filter(&settings("solid")).contains("color=0xedf0eb"));
    }
    #[test]
    fn output_names_never_overwrite() {
        let dir = std::env::temp_dir().join(format!("adshift-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let a = reserve_output(&dir, "ad.mp4").unwrap();
        fs::write(&a, b"original").unwrap();
        let b = reserve_output(&dir, "ad.mp4").unwrap();
        assert_ne!(a, b);
        assert_eq!(fs::read(&a).unwrap(), b"original");
        fs::remove_dir_all(dir).unwrap();
    }
}
