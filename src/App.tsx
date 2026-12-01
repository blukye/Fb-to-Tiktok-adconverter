import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronRight,
  CircleHelp,
  Clapperboard,
  Film,
  Folder,
  FolderOpen,
  Layers3,
  LoaderCircle,
  Maximize2,
  Minus,
  Scan,
  ScanText,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
  X,
} from "lucide-react";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";

import PreferencesDialog from "./PreferencesDialog";
import { accentTheme, DEFAULT_ACCENT, isHexColor } from "./theme";

import CaptionEditor from "./captions/CaptionEditor";
import CaptionFrame from "./captions/CaptionFrame";
import type { CaptionPlan } from "./captions/detection";

type Video = {
  id: string;
  path: string;
  name: string;
  duration: number;
  width: number;
  height: number;
  bytes: number;
  status: "ready" | "converting" | "done" | "error" | "cancelled";
  progress: number;
  output?: string;
  error?: string;
  url?: string;
  captions?: CaptionPlan;
};
type Settings = {
  mode: "blur" | "solid" | "fill";
  color: string;
  quality: "standard" | "high";
  outputDir: string;
  accentColor: string;
};
type Progress = Pick<Video, "id" | "status" | "progress" | "output" | "error">;
const desktop = isTauri();
const time = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const defaults: Settings = {
  mode: "blur",
  color: "#e9e8df",
  quality: "standard",
  outputDir: "",
  accentColor: DEFAULT_ACCENT,
};
function savedSettings(): Settings {
  try {
    const saved = JSON.parse(
      localStorage.getItem("adshift-settings-v1") || "{}",
    );
    return {
      ...defaults,
      ...saved,
      accentColor: isHexColor(saved.accentColor)
        ? saved.accentColor
        : DEFAULT_ACCENT,
    };
  } catch {
    return defaults;
  }
}

export default function App() {
  const [videos, setVideos] = useState<Video[]>([]);
  const [selected, setSelected] = useState<string>();
  const [settings, setSettings] = useState<Settings>(savedSettings);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [help, setHelp] = useState(false);
  const [captionEditing, setCaptionEditing] = useState<string>();
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [folderError, setFolderError] = useState("");
  const [tab, setTab] = useState<"all" | "done">("all");
  const input = useRef<HTMLInputElement>(null);
  const backgroundVideo = useRef<HTMLVideoElement>(null);
  const urls = useRef<string[]>([]);
  const active = videos.find((v) => v.id === selected) || videos[0];
  const ready = videos.filter((v) => v.status !== "done");
  const done = videos.filter((v) => v.status === "done").length;
  const totalProgress = videos.length
    ? videos.reduce((sum, v) => sum + v.progress, 0) / videos.length
    : 0;
  const update = (patch: Partial<Settings>) =>
    setSettings((s) => ({ ...s, ...patch }));

  const addPaths = useCallback(async (paths: string[]) => {
    setLoading(true);
    setError("");
    const results = await Promise.allSettled(
      paths.map((path) =>
        invoke<Omit<Video, "id" | "status" | "progress">>("inspect_video", {
          path,
        }),
      ),
    );
    const additions: Video[] = [];
    const errors: string[] = [];
    results.forEach((r) => {
      if (r.status === "fulfilled")
        additions.push({
          ...r.value,
          id: crypto.randomUUID(),
          status: "ready",
          progress: 0,
          url: convertFileSrc(r.value.path),
        });
      else errors.push(String(r.reason));
    });
    setVideos((old) => [
      ...old,
      ...additions.filter((v) => !old.some((o) => o.path === v.path)),
    ]);
    if (errors.length) setError(errors.join(" "));
    setLoading(false);
  }, []);

  useEffect(() => {
    localStorage.setItem("adshift-settings-v1", JSON.stringify(settings));
  }, [settings]);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    const cleanups: (() => void)[] = [];
    const register = async () => {
      const handlers = await Promise.all([
        listen<Progress>("conversion-progress", (e) =>
          setVideos((v) =>
            v.map((item) =>
              item.id === e.payload.id ? { ...item, ...e.payload } : item,
            ),
          ),
        ),
        listen("batch-finished", () => setBusy(false)),
        getCurrentWindow().onDragDropEvent((e) => {
          setDragging(e.payload.type === "enter" || e.payload.type === "over");
          if (e.payload.type === "drop") void addPaths(e.payload.paths);
        }),
      ]);
      if (disposed) handlers.forEach((fn) => fn());
      else cleanups.push(...handlers);
    };
    void register().catch((e) => setError(String(e)));
    void invoke<string>("default_output")
      .then((path) =>
        setSettings((s) => (s.outputDir ? s : { ...s, outputDir: path })),
      )
      .catch((e) => setError(String(e)));
    return () => {
      disposed = true;
      cleanups.forEach((fn) => fn());
    };
  }, [addPaths]);
  useEffect(() => () => urls.current.forEach(URL.revokeObjectURL), []);

  async function browse() {
    if (!desktop) {
      input.current?.click();
      return;
    }
    try {
      const paths = await open({
        multiple: true,
        filters: [{ name: "Video ads", extensions: ["mp4", "mov"] }],
      });
      if (paths) await addPaths(typeof paths === "string" ? [paths] : paths);
    } catch (e) {
      setError(String(e));
    }
  }
  async function addBrowserFiles(files: File[]) {
    const additions: Video[] = [];
    for (const file of files) {
      if (!/\.(mp4|mov)$/i.test(file.name)) {
        setError("Choose MP4 or MOV videos.");
        continue;
      }
      const url = URL.createObjectURL(file);
      urls.current.push(url);
      const metadata = await new Promise<{
        duration: number;
        width: number;
        height: number;
      } | null>((resolve) => {
        const video = document.createElement("video");
        video.preload = "metadata";
        const timer = window.setTimeout(() => {
          video.removeAttribute("src");
          video.load();
          resolve(null);
        }, 10000);
        video.onloadedmetadata = () => {
          clearTimeout(timer);
          resolve({
            duration: video.duration,
            width: video.videoWidth,
            height: video.videoHeight,
          });
        };
        video.onerror = () => {
          clearTimeout(timer);
          resolve(null);
        };
        video.src = url;
      });
      if (metadata)
        additions.push({
          id: crypto.randomUUID(),
          path: file.name,
          name: file.name,
          bytes: file.size,
          ...metadata,
          status: "ready",
          progress: 0,
          url,
        });
      else setError(`Cannot preview ${file.name}. Try it in the desktop app.`);
    }
    setVideos((v) => [...v, ...additions]);
  }
  async function chooseFolder() {
    setFolderError("");
    if (!desktop) {
      setFolderError("Open the desktop app to choose a save folder.");
      return;
    }
    try {
      const folder = await open({
        directory: true,
        multiple: false,
        title: "Choose where converted ads are saved",
        defaultPath: settings.outputDir || undefined,
      });
      if (typeof folder === "string") update({ outputDir: folder });
    } catch (e) {
      setFolderError(String(e));
    }
  }
  async function convert() {
    if (!desktop) {
      setError(
        "This is the browser preview. Launch the desktop app with npm run desktop to export using bundled FFmpeg.",
      );
      return;
    }
    setError("");
    setBusy(true);
    setVideos((v) =>
      v.map((item) =>
        item.status === "done"
          ? item
          : { ...item, status: "ready", progress: 0, error: undefined },
      ),
    );
    try {
      await invoke("start_batch", {
        jobs: ready.map(({ id, path, duration, width, height, captions }) => ({
          id,
          path,
          duration,
          width,
          height,
          captions,
        })),
        settings,
      });
    } catch (e) {
      setBusy(false);
      setError(String(e));
    }
  }
  async function cancel() {
    try {
      await invoke("cancel_batch");
    } catch (e) {
      setError(String(e));
    }
  }
  async function folder() {
    try {
      await invoke("open_folder", { path: settings.outputDir });
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="app-shell" style={accentTheme(settings.accentColor)}>
      <header className="titlebar" data-tauri-drag-region>
        <div className="brand" data-tauri-drag-region>
          <span className="brand-icon">
            <Scan size={21} strokeWidth={2.7} />
          </span>
          adshift<span className="brand-dot">®</span>
        </div>
        <div className="format-route">
          <div>
            <span className="mini-frame source-frame" />
            <b>4:5</b>
            <small>FACEBOOK</small>
          </div>
          <ArrowRight size={21} />
          <div>
            <span className="mini-frame target-frame" />
            <b>9:16</b>
            <small>TIKTOK</small>
          </div>
        </div>
        <div className="window-actions">
          <button title="Help" aria-label="Help" onClick={() => setHelp(true)}>
            <CircleHelp size={17} />
          </button>
          <button
            title="Settings"
            aria-label="Settings"
            onClick={() => setPreferencesOpen(true)}
          >
            <Settings2 size={18} />
          </button>
          <span className="window-divider" />
          {desktop && (
            <>
              <button
                aria-label="Minimize window"
                onClick={() => void getCurrentWindow().minimize()}
              >
                <Minus size={16} />
              </button>
              <button
                aria-label="Maximize window"
                onClick={() => void getCurrentWindow().toggleMaximize()}
              >
                <Square size={12} />
              </button>
              <button
                aria-label="Close window"
                onClick={() => {
                  if (
                    !busy ||
                    window.confirm(
                      "A conversion is running. Close the app and stop exporting?",
                    )
                  )
                    void getCurrentWindow().close();
                }}
              >
                <X size={17} />
              </button>
            </>
          )}
        </div>
      </header>
      <main>
        {!desktop && (
          <div className="browser-notice">
            <Film size={15} /> Browser preview · Add a video to explore. Export
            runs in the desktop app.
          </div>
        )}
        <div className="workspace">
          <section className="queue-panel">
            <div className="panel-heading">
              <div>
                <Layers3 size={18} />
                <h2>Your workspace</h2>
                <span className="count-badge">
                  {String(videos.length).padStart(2, "0")}
                </span>
              </div>
            </div>
            <button
              className={`dropzone ${dragging ? "dragging" : ""}`}
              onClick={() => void browse()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                if (!desktop)
                  void addBrowserFiles(Array.from(e.dataTransfer.files));
              }}
            >
              <div className="upload-symbol">
                <Upload size={25} strokeWidth={2.4} />
                <span className="upload-plus">+</span>
              </div>
              <h3>
                {loading
                  ? "Reading your videos…"
                  : dragging
                    ? "A perfect landing spot."
                    : "Drop your ads here."}
              </h3>
              <p>
                Or <span>browse files</span> to get things moving
              </p>
              <div className="file-types">
                <span>MP4</span>
                <span>MOV</span>
                <i /> Add multiple videos at once
              </div>
            </button>
            <input
              ref={input}
              type="file"
              multiple
              accept=".mp4,.mov"
              hidden
              onChange={(e) => {
                void addBrowserFiles(Array.from(e.target.files || []));
                e.target.value = "";
              }}
            />
            <div className="queue-toolbar">
              <div className="queue-tabs">
                <button
                  className={tab === "all" ? "active" : ""}
                  onClick={() => setTab("all")}
                >
                  In queue <span>{videos.length}</span>
                </button>
                <button
                  className={tab === "done" ? "active" : ""}
                  onClick={() => setTab("done")}
                >
                  Completed <span>{done}</span>
                </button>
              </div>
              <button
                className="text-button"
                disabled={busy || !videos.length}
                onClick={() => {
                  setVideos([]);
                  setSelected(undefined);
                }}
              >
                Clear all
              </button>
            </div>
            <div className="video-list">
              {videos
                .filter((v) => tab === "all" || v.status === "done")
                .map((v) => (
                  <div
                    key={v.id}
                    className={`video-row ${active?.id === v.id ? "selected" : ""}`}
                  >
                    <button
                      className="video-select"
                      aria-label={`Preview ${v.name}`}
                      onClick={() => setSelected(v.id)}
                    >
                      <div className="thumbnail">
                        {v.url ? (
                          <video src={v.url} muted preload="metadata" />
                        ) : (
                          <Film size={22} />
                        )}
                        <span>
                          {v.status === "done" ? (
                            <Check size={13} />
                          ) : (
                            <Film size={12} />
                          )}
                        </span>
                      </div>
                      <div className="video-detail">
                        <strong>{v.name}</strong>
                        <small>
                          {v.width} × {v.height}
                          <i />
                          {time(v.duration)}
                          <i />
                          {(v.bytes / 1048576).toFixed(1)} MB
                        </small>
                        {v.status === "converting" ? (
                          <div className="row-progress">
                            <span style={{ width: `${v.progress}%` }} />
                          </div>
                        ) : (
                          <span className={`status ${v.status}`}>
                            {v.status === "done"
                              ? "Exported successfully"
                              : v.status === "error"
                                ? "Export failed — retry available"
                                : v.status === "cancelled"
                                  ? "Cancelled — ready to retry"
                                  : "Ready to shift"}
                          </span>
                        )}
                        {v.error && (
                          <small className="inline-error" title={v.error}>
                            {v.error.slice(0, 140)}
                          </small>
                        )}
                      </div>
                    </button>
                    {v.status === "converting" ? (
                      <span className="percent">{Math.round(v.progress)}%</span>
                    ) : v.status === "done" ? (
                      <span className="done-icon">
                        <CheckCheck size={19} />
                      </span>
                    ) : (
                      <button
                        className="remove-button"
                        disabled={busy}
                        aria-label={`Remove ${v.name}`}
                        onClick={() =>
                          setVideos((items) =>
                            items.filter((item) => item.id !== v.id),
                          )
                        }
                      >
                        <X size={15} />
                      </button>
                    )}
                  </div>
                ))}
              {!videos.length && (
                <div className="queue-empty">
                  <span className="empty-stack">
                    <Film size={23} />
                  </span>
                  <p>Big things start with a small drop.</p>
                  <small>
                    Your videos will appear here, ready for their next format.
                  </small>
                </div>
              )}
              {tab === "done" && videos.length > 0 && done === 0 && (
                <div className="queue-empty">
                  <CheckCheck size={24} />
                  <p>Your exports will land here.</p>
                </div>
              )}
            </div>
            <div className="queue-bottom">
              <span className="queue-duration">
                {videos.length} {videos.length === 1 ? "video" : "videos"} ·{" "}
                {time(videos.reduce((s, v) => s + v.duration, 0))} total
              </span>
            </div>
          </section>
          <aside className="settings-panel">
            <div className="panel-heading">
              <div>
                <SlidersHorizontal size={17} />
                <h2>The finishing touches</h2>
              </div>
            </div>
            <div className="preview-area">
              <div
                className={`phone-preview mode-${settings.mode}`}
                style={{ backgroundColor: settings.color }}
              >
                {active?.captions?.enabled ? (
                  <CaptionFrame
                    video={active}
                    mode={settings.mode}
                    color={settings.color}
                  />
                ) : active?.url ? (
                  <>
                    <video
                      className="preview-bg"
                      src={active.url}
                      muted
                      key={`bg-${active.id}`}
                      ref={backgroundVideo}
                    />
                    <video
                      className="preview-video"
                      src={active.url}
                      controls
                      playsInline
                      key={active.id}
                      onTimeUpdate={(e) => {
                        if (
                          backgroundVideo.current &&
                          Math.abs(
                            backgroundVideo.current.currentTime -
                              e.currentTarget.currentTime,
                          ) > 0.2
                        )
                          backgroundVideo.current.currentTime =
                            e.currentTarget.currentTime;
                      }}
                    />
                  </>
                ) : (
                  <>
                    <div className="preview-art-bg" />
                    <div className="preview-art">
                      <span className="art-kicker">
                        MORE ROOM.
                        <br />
                        SAME STORY.
                      </span>
                      <div className="art-orbit" />
                      <div className="art-object">
                        <span>a.</span>
                      </div>
                      <span className="art-footer">MADE TO STAND OUT. ↗</span>
                    </div>
                  </>
                )}
                <span className="preview-ratio">9:16</span>
              </div>
              <div className="preview-note">
                <span className="preview-note-icon">
                  <Maximize2 size={15} />
                </span>
                <b>
                  {settings.mode === "fill"
                    ? "Fill every pixel."
                    : "Nothing left behind."}
                </b>
                <p>
                  {settings.mode === "fill" ? (
                    <>
                      Zooms to fill the frame.
                      <br />
                      Edges are cropped to fit 9:16.
                    </>
                  ) : (
                    <>
                      Your full ad stays front and center.
                      <br />
                      We just give it a little more space.
                    </>
                  )}
                </p>
                <span className="resolution-label">
                  1080 × 1920 <Check size={12} />
                </span>
              </div>
            </div>
            <div className="setting-block">
              <div className="setting-label">
                <span>01</span>
                <h3>Framing</h3>
                <span className="recommended">YOUR CALL</span>
              </div>
              <div className="mode-options">
                <button
                  disabled={busy}
                  className={
                    settings.mode === "blur" ? "mode-card active" : "mode-card"
                  }
                  onClick={() => update({ mode: "blur" })}
                >
                  <span className="mode-swatch blur-swatch">
                    <span />
                  </span>
                  <span>
                    <b>Blur pad</b>
                    <small>A natural extension</small>
                  </span>
                  <span className="radio">
                    {settings.mode === "blur" && <span />}
                  </span>
                </button>
                <button
                  disabled={busy}
                  className={
                    settings.mode === "solid" ? "mode-card active" : "mode-card"
                  }
                  onClick={() => update({ mode: "solid" })}
                >
                  <span className="mode-swatch solid-swatch">
                    <span />
                  </span>
                  <span>
                    <b>Solid color</b>
                    <small>Clean & simple</small>
                  </span>
                  <span className="radio">
                    {settings.mode === "solid" && <span />}
                  </span>
                </button>
              </div>
              <button
                disabled={busy}
                aria-pressed={settings.mode === "fill"}
                className={`mode-card fill-card ${settings.mode === "fill" ? "active" : ""}`}
                onClick={() => update({ mode: "fill" })}
              >
                <span className="mode-swatch fill-swatch">
                  <Maximize2 size={16} />
                </span>
                <span>
                  <b>Fill 9:16</b>
                  <small>Crop edges · no bars</small>
                </span>
                <span className="radio">
                  {settings.mode === "fill" && <span />}
                </span>
              </button>
              {settings.mode === "solid" && (
                <div className="color-picker">
                  <label htmlFor="color">Padding color</label>
                  <input
                    id="color"
                    type="color"
                    value={settings.color}
                    disabled={busy}
                    onChange={(e) => update({ color: e.target.value })}
                  />
                  <span>{settings.color.toUpperCase()}</span>
                </div>
              )}
            </div>
            <div className="setting-block caption-feature">
              <div>
                <ScanText size={17} />
                <div>
                  <h3>Subtitle safe zone</h3>
                  <p>
                    {active?.captions?.enabled
                      ? active.captions.method === "pixels"
                        ? "Original subtitle text lifted"
                        : `${active.captions.cues.length} captions lifted`
                      : "Lift burned-in text above the ad overlay"}
                  </p>
                </div>
              </div>
              <div className="caption-feature-actions">
                <button
                  disabled={!active || busy}
                  onClick={() => setCaptionEditing(active?.id)}
                >
                  {active?.captions ? "Edit subtitles" : "Lift subtitles"}
                </button>
                {active?.captions && (
                  <label>
                    <input
                      aria-label="Use lifted subtitles"
                      type="checkbox"
                      disabled={busy}
                      checked={active.captions.enabled}
                      onChange={(event) =>
                        setVideos((items) =>
                          items.map((v) =>
                            v.id === active.id
                              ? {
                                  ...v,
                                  status: "ready",
                                  progress: 0,
                                  captions: {
                                    ...v.captions!,
                                    enabled: event.target.checked,
                                  },
                                }
                              : v,
                          ),
                        )
                      }
                    />{" "}
                    On
                  </label>
                )}
              </div>
            </div>
            <div className="setting-block quality-block">
              <div className="setting-label">
                <span>02</span>
                <h3>Export quality</h3>
              </div>
              <select
                aria-label="Export quality"
                disabled={busy}
                value={settings.quality}
                onChange={(e) =>
                  update({ quality: e.target.value as Settings["quality"] })
                }
              >
                <option value="standard">
                  Balanced · Great quality, smaller files
                </option>
                <option value="high">
                  High · Maximum detail, larger files
                </option>
              </select>
              <span className="codec-note">
                MP4 · H.264 + AAC · Original audio preserved
              </span>
            </div>
            <div className="setting-block output-block">
              <div className="setting-label">
                <span>03</span>
                <h3>Save converted ads to</h3>
              </div>
              <button
                className="folder-picker"
                aria-label="Change export folder"
                disabled={busy}
                onClick={() => void chooseFolder()}
              >
                <Folder size={17} />
                <span title={settings.outputDir}>
                  {settings.outputDir || "Choose output folder"}
                </span>
                <ChevronRight size={15} />
              </button>
              {folderError && (
                <p className="preference-error" role="alert">
                  {folderError}
                </p>
              )}
            </div>
          </aside>
        </div>
        {error && (
          <div className="error-banner" role="alert">
            <span>{error}</span>
            <button aria-label="Dismiss message" onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}
        <section className="export-bar">
          <div className="export-copy">
            <span className="export-icon">
              {busy ? (
                <LoaderCircle className="spin" size={22} />
              ) : done > 0 && done === videos.length ? (
                <CheckCheck size={23} />
              ) : (
                <Sparkles size={23} />
              )}
            </span>
            <div>
              <b>
                {busy
                  ? `Shifting your perspective… ${Math.round(totalProgress)}%`
                  : done > 0 && done === videos.length
                    ? "Export"
                    : "Same great ad. A whole new format."}
              </b>
              <small>
                {busy
                  ? "You can keep adding videos for the next batch."
                  : `1080 × 1920 px · ${settings.mode === "fill" ? "Center crop" : "No cropping"} · Ready for TikTok`}
              </small>
            </div>
          </div>
          <div className="export-actions">
            {done > 0 && desktop && (
              <button
                className="open-folder"
                onClick={() => void folder()}
                title="Open output folder"
              >
                <FolderOpen size={18} />
              </button>
            )}
            {busy ? (
              <button
                className="convert-button cancel-button"
                onClick={() => void cancel()}
              >
                <Square size={14} /> Stop export
              </button>
            ) : (
              <button
                className="convert-button"
                disabled={!ready.length || loading}
                onClick={() => void convert()}
              >
                Convert {ready.length ? ready.length : ""}{" "}
                {ready.length === 1 ? "video" : "videos"}
                <ArrowUpRight size={21} strokeWidth={2.7} />
              </button>
            )}
          </div>
          {busy && (
            <div className="batch-progress">
              <span style={{ width: `${totalProgress}%` }} />
            </div>
          )}
        </section>
      </main>
      {captionEditing && videos.find((v) => v.id === captionEditing) && (
        <CaptionEditor
          video={videos.find((v) => v.id === captionEditing)!}
          mode={settings.mode}
          color={settings.color}
          onClose={() => setCaptionEditing(undefined)}
          onApply={(plan) => {
            setVideos((items) =>
              items.map((v) =>
                v.id === captionEditing
                  ? {
                      ...v,
                      captions: plan,
                      status: "ready",
                      progress: 0,
                      error: undefined,
                    }
                  : v,
              ),
            );
            setCaptionEditing(undefined);
          }}
        />
      )}
      {preferencesOpen && (
        <PreferencesDialog
          accent={settings.accentColor}
          outputDir={settings.outputDir}
          busy={busy}
          error={folderError}
          onAccentChange={(accentColor) => update({ accentColor })}
          onChooseFolder={chooseFolder}
          onClose={() => setPreferencesOpen(false)}
        />
      )}
      {help && (
        <div className="modal-backdrop" onClick={() => setHelp(false)}>
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="help-title"
            className="help-modal"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="modal-close"
              aria-label="Close help"
              onClick={() => setHelp(false)}
            >
              <X size={20} />
            </button>
            <Clapperboard size={32} />
            <h2 id="help-title">A little shift. That's it.</h2>
            <p>1. Drop MP4 or MOV ads into your workspace.</p>
            <p>
              2. Choose blur or solid padding, or Fill 9:16 to crop edges and
              remove bars. Then choose an output folder.
            </p>
            <p>
              3. Convert. Your originals stay safe; new files get a _9x16
              suffix. Duplicate names get a number.
            </p>
            <p>
              Processing happens on your device using bundled FFmpeg. Audio is
              kept when present. Stop export to cancel; finished videos stay
              saved.
            </p>
            <button className="convert-button" onClick={() => setHelp(false)}>
              Let's make room <ArrowRight size={18} />
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
