import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { Check, LoaderCircle, ScanText, X } from "lucide-react";
import { destinationBox, setDestination } from "./destination";

import { scanVideo } from "./scan";
import { defaultPlan, detectedRegion, type CaptionPlan } from "./detection";
export type CaptionVideo = {
  path: string;
  name: string;
  width: number;
  height: number;
  duration: number;
  url?: string;
  captions?: CaptionPlan;
};
export default function CaptionEditor({
  video,
  mode,
  color,
  onApply,
  onClose,
}: {
  video: CaptionVideo;
  mode: string;
  color: string;
  onApply: (plan: CaptionPlan) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    abort = useRef<AbortController | null>(null),
    source = useRef<HTMLVideoElement>(null);
  const opener = useRef(
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  const [plan, setPlan] = useState<CaptionPlan>(() => {
    const p = structuredClone(video.captions ?? defaultPlan());
    p.sourceAreaManual = false;
    p.region = detectedRegion(p.detections?.length ? p.detections : p.cues);
    return setDestination(
      p,
      p.destination ?? {
        x: Math.max(0.02, p.x - 0.38),
        y: Math.max(0.02, p.y - 0.08),
        w: 0.76,
        h: 0.08,
      },
    );
  });
  const [progress, setProgress] = useState(""),
    [error, setError] = useState(""),
    [scanning, setScanning] = useState(false),
    [preview, setPreview] = useState(""),
    [rendering, setRendering] = useState(false),
    [time, setTime] = useState(0);
  const version = useRef(0),
    renderingNow = useRef(false);
  const [renderedState, setRenderedState] = useState<{
    plan: CaptionPlan;
    time: number;
  } | null>(null);
  const [showRendered, setShowRendered] = useState(false);
  const box = destinationBox(plan);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    box: typeof box;
    width: number;
    height: number;
  } | null>(null);
  const showingRendered =
    !!preview &&
    showRendered &&
    renderedState?.plan === plan &&
    renderedState.time === time;
  const [scanNotice, setScanNotice] = useState("");
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      version.current++;
      abort.current?.abort();
      node.close();
      opener.current?.focus();
    };
  }, []);
  async function renderPreview() {
    if (renderingNow.current || !plan.cues.length || !isTauri()) return;
    renderingNow.current = true;
    const generation = ++version.current;
    const snapshot = { plan, time };
    setRendering(true);
    setError("");
    try {
      const image = await invoke<string>("subtitle_preview", {
        path: video.path,
        width: video.width,
        height: video.height,
        duration: video.duration,
        mode,
        color,
        ...snapshot,
      });
      if (generation === version.current) {
        setPreview(image);
        setRenderedState(snapshot);
        setShowRendered(true);
      }
    } catch (e) {
      if (generation === version.current) setError(String(e));
    } finally {
      renderingNow.current = false;
      if (generation === version.current) setRendering(false);
    }
  }
  useEffect(() => {
    if (source.current)
      source.current.currentTime = Math.min(
        time,
        Math.max(0, video.duration - 0.01),
      );
  }, [time, video.duration, showingRendered]);
  const scan = useCallback(async () => {
    if (abort.current && !abort.current.signal.aborted) return;
    const controller = new AbortController();
    abort.current = controller;
    setError("");
    setScanNotice("");
    setScanning(true);
    try {
      const analysis = await scanVideo(
        video.path,
        video.duration,
        (message) => {
          if (!controller.signal.aborted && abort.current === controller)
            setProgress(message);
        },
        controller.signal,
        video.url,
      );
      if (controller.signal.aborted || abort.current !== controller) return;
      const { cues, detections } = analysis;
      setPlan((p) => ({
        ...p,
        enabled: true,
        cues,
        detections,
        sourceAreaManual: false,
        region: detectedRegion(detections.length ? detections : cues),
      }));
      if (cues.length) setTime((cues[0].start + cues[0].end) / 2);
      if (cues.length && !detections.length)
        setScanNotice(
          "Text was read, but its pixels could not be isolated. Try Rebuild text for this clip.",
        );
      else if (!cues.length)
        setScanNotice(
          "No reliable lower subtitles found. Try a clip with clearer lower subtitles.",
        );
    } catch (e) {
      if (!controller.signal.aborted && abort.current === controller)
        setError(String(e));
    } finally {
      if (abort.current === controller) {
        abort.current = null;
        setScanning(false);
        setProgress("");
      }
    }
  }, [video.path, video.duration, video.url]);
  const hasSavedCaptions = Boolean(video.captions?.cues.length);
  useEffect(() => {
    if (hasSavedCaptions) return;
    const timer = setTimeout(() => void scan(), 0);
    return () => {
      clearTimeout(timer);
      abort.current?.abort();
    };
  }, [scan, hasSavedCaptions]);
  const current = plan.cues.find((c) => time >= c.start && time < c.end);
  return (
    <dialog
      ref={dialog}
      className="caption-editor"
      aria-labelledby="caption-title"
      onCancel={onClose}
    >
      <div className="preferences-heading">
        <div>
          <ScanText size={22} />
          <h2 id="caption-title">Lift subtitles</h2>
        </div>
        <button
          aria-label="Close subtitle editor"
          className="preferences-close"
          onClick={onClose}
          autoFocus
        >
          <X size={20} />
        </button>
      </div>
      <p className="caption-intro">
        Subtitles are detected automatically. Move them above the lower ad overlay.
      </p>
      <div className="caption-editor-grid">
        <div className="caption-preview-column">
          <div className="caption-stage">
            {showingRendered ? (
              <img src={preview} alt="Rendered subtitle relocation preview" />
            ) : (
              <video
                ref={source}
                src={video.url || convertFileSrc(video.path)}
                muted
                playsInline
                preload="auto"
                onLoadedMetadata={() => {
                  if (source.current)
                    source.current.currentTime = Math.min(
                      time,
                      Math.max(0, video.duration - 0.01),
                    );
                }}
                style={{ objectFit: mode === "fill" ? "cover" : "contain" }}
              />
            )}
            <div className="caption-safe-guide">
              <span>Approximate overlay area</span>
            </div>
            {!showingRendered && (
              <div
                className="caption-placeholder"
                aria-label="Moved subtitle text box"
                data-testid="caption-placeholder"
                onPointerDown={(e) => {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  const stage = e.currentTarget.parentElement!;
                  drag.current = {
                    id: e.pointerId,
                    x: e.clientX,
                    y: e.clientY,
                    box,
                    width: stage.clientWidth,
                    height: stage.clientHeight,
                  };
                }}
                onPointerMove={(e) => {
                  const start = drag.current;
                  if (start && start.id === e.pointerId)
                    setPlan((p) =>
                      setDestination(p, {
                        x: start.box.x + (e.clientX - start.x) / start.width,
                        y: start.box.y + (e.clientY - start.y) / start.height,
                      }),
                    );
                }}
                onPointerUp={(e) => {
                  drag.current = null;
                  if (e.currentTarget.hasPointerCapture(e.pointerId))
                    e.currentTarget.releasePointerCapture(e.pointerId);
                }}
                onPointerCancel={() => {
                  drag.current = null;
                }}
                style={{
                  left: `${box.x * 100}%`,
                  top: `${box.y * 100}%`,
                  width: `${box.w * 100}%`,
                  height: `${box.h * 100}%`,
                  transform: "none",
                  fontSize: `${(plan.fontSize / 1080) * 100}cqw`,
                  fontWeight: plan.method === "pixels" ? 900 : 700,
                }}
              >
                <span>text</span>
              </div>
            )}
            <span className="caption-preview-mode">
              {showingRendered ? "Rendered frame" : "Layout guide"}
            </span>
            {rendering && (
              <span className="caption-rendering">
                <LoaderCircle className="spin" size={14} /> Rendering
              </span>
            )}
          </div>
          <label className="caption-scrubber">
            Preview at {time.toFixed(2)}s
            <input
              aria-label="Subtitle preview time"
              type="range"
              min="0"
              max={Math.max(0, video.duration - 0.01)}
              step="0.05"
              value={time}
              onChange={(e) => setTime(Number(e.target.value))}
            />
          </label>
          <div className="caption-preview-actions">
            {showingRendered ? (
              <button
                className="change-folder-button"
                onClick={() => setShowRendered(false)}
              >
                Back to layout guide
              </button>
            ) : (
              <button
                className="change-folder-button"
                disabled={
                  rendering || scanning || !plan.cues.length || !isTauri()
                }
                onClick={() => void renderPreview()}
              >
                {rendering ? (
                  <LoaderCircle className="spin" size={14} />
                ) : (
                  <ScanText size={14} />
                )}{" "}
                Render preview
              </button>
            )}
          </div>
          <output
            className="caption-dimensions"
            aria-label="Maximum sentence dimensions"
          >
            {Math.round(box.w * 1080)} × {Math.round(box.h * 1920)} px · moved
            text box
          </output>
          <p className="caption-guide-note">
            Adjust the guide instantly, then render a frame to check the actual
            subtitles. TikTok overlays vary; check the final ad preview.
          </p>
        </div>
        <div className="caption-controls">
          <div className="caption-scan-row">
            <button
              className="change-folder-button"
              disabled={scanning}
              onClick={() => void scan()}
            >
              {scanning ? (
                <LoaderCircle className="spin" size={16} />
              ) : (
                <ScanText size={16} />
              )}{" "}
              {plan.cues.length ? "Rescan subtitles" : "Detect subtitles"}
            </button>
            {scanning && (
              <button
                className="text-button"
                onClick={() => abort.current?.abort()}
              >
                Cancel scan
              </button>
            )}
          </div>
          {progress && (
            <p role="status" className="caption-progress">
              {progress}
            </p>
          )}
          {scanNotice && (
            <p className="caption-explanation" role="status">
              {scanNotice}
            </p>
          )}
          <p className="caption-explanation">
            Original-style mode keeps the source font, colors, highlight boxes,
            and timing. Rebuild mode creates newly typeset text.
          </p>
          <label className="caption-method">
            Relocation method
            <select
              aria-label="Subtitle relocation method"
              value={plan.method ?? "text"}
              onChange={(event) =>
                setPlan((p) => ({
                  ...p,
                  method: event.target.value as "pixels" | "text",
                }))
              }
            >
              <option value="pixels">
                Original style · keep font, colors and timing
              </option>
              <option value="text">Rebuild text · review OCR wording</option>
            </select>
          </label>
          <div className="caption-layout-controls">
            <b>Moved text</b>
            <p className="caption-explanation">
              Move and resize the “text” box here, or drag it on the preview.
              Subtitles fit inside without stretching.
            </p>
            {(
              [
                ["Top", "y", 2, 98 - box.h * 100],
                ["Height", "h", 3, 30],
                ["Width", "w", 20, 96],
                ["Left", "x", 2, 98 - box.w * 100],
              ] as const
            ).map(([label, key, min, max]) => (
              <label key={key}>
                {label}
                <span>{Math.round(box[key] * 1000) / 10}%</span>
                <input
                  aria-label={`Moved text ${label.toLowerCase()}`}
                  type="range"
                  min={min}
                  max={Math.max(min, max)}
                  step={key === "w" || key === "x" ? 1 : 0.5}
                  value={box[key] * 100}
                  onChange={(e) =>
                    setPlan((p) =>
                      setDestination(p, {
                        [key]: Number(e.target.value) / 100,
                      }),
                    )
                  }
                />
              </label>
            ))}
          </div>
          <label className="caption-repair">
            <input
              type="checkbox"
              checked={plan.repair}
              onChange={(e) =>
                setPlan((p) => ({ ...p, repair: e.target.checked }))
              }
            />{" "}
            Repair original subtitle area
          </label>
          <p className="caption-explanation">
            Source subtitles are detected automatically. These controls only
            position and size the moved text.
          </p>
          {plan.method !== "pixels" && (
            <>
              <div className="caption-cue-heading">
                <b>Review {plan.cues.length} captions</b>
                <span>Start / end in seconds</span>
              </div>
              <div className="caption-cue-list">
                {plan.cues.map((cue, i) => (
                  <div
                    className={`caption-cue ${current === cue ? "active" : ""}`}
                    key={i}
                  >
                    <button
                      aria-label={`Preview caption ${i + 1}`}
                      onClick={() => setTime((cue.start + cue.end) / 2)}
                    >
                      {i + 1}
                    </button>
                    <div>
                      <div className="caption-times">
                        <input
                          aria-label={`Caption ${i + 1} start`}
                          type="number"
                          min="0"
                          max={cue.end - 0.01}
                          step=".05"
                          value={cue.start}
                          onChange={(e) =>
                            setPlan((p) => ({
                              ...p,
                              cues: p.cues.map((c, n) =>
                                n === i
                                  ? {
                                      ...c,
                                      start: Math.min(
                                        c.end - 0.01,
                                        Math.max(0, Number(e.target.value)),
                                      ),
                                    }
                                  : c,
                              ),
                            }))
                          }
                        />
                        <span>→</span>
                        <input
                          aria-label={`Caption ${i + 1} end`}
                          type="number"
                          min={cue.start + 0.01}
                          max={video.duration}
                          step=".05"
                          value={cue.end}
                          onChange={(e) =>
                            setPlan((p) => ({
                              ...p,
                              cues: p.cues.map((c, n) =>
                                n === i
                                  ? {
                                      ...c,
                                      end: Math.min(
                                        video.duration,
                                        Math.max(
                                          c.start + 0.01,
                                          Number(e.target.value),
                                        ),
                                      ),
                                    }
                                  : c,
                              ),
                            }))
                          }
                        />
                        <button
                          aria-label={`Delete caption ${i + 1}`}
                          onClick={() =>
                            setPlan((p) => ({
                              ...p,
                              cues: p.cues.filter((_, n) => n !== i),
                            }))
                          }
                        >
                          <X size={12} />
                        </button>
                      </div>
                      <textarea
                        aria-label={`Caption ${i + 1} text`}
                        value={cue.text}
                        rows={2}
                        onFocus={() => setTime((cue.start + cue.end) / 2)}
                        onChange={(e) =>
                          setPlan((p) => ({
                            ...p,
                            cues: p.cues.map((c, n) =>
                              n === i ? { ...c, text: e.target.value } : c,
                            ),
                          }))
                        }
                      />
                      {cue.confidence < 65 && (
                        <small>Low OCR confidence — check this line.</small>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      {error && (
        <p className="preference-error" role="alert">
          {error}
        </p>
      )}
      <div className="preferences-footer">
        <span>Subtitles are applied to this video only.</span>
        <button
          className="convert-button"
          disabled={
            scanning ||
            !plan.cues.length ||
            (plan.method === "pixels" && plan.detections?.length === 0) ||
            plan.cues.some((c) => !c.text.trim())
          }
          onClick={() => onApply({ ...plan, enabled: true })}
        >
          <Check size={16} /> Use subtitles
        </button>
      </div>
    </dialog>
  );
}
