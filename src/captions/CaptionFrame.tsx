import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { LoaderCircle } from "lucide-react";
import type { CaptionVideo } from "./CaptionEditor";
export default function CaptionFrame({
  video,
  mode,
  color,
}: {
  video: CaptionVideo;
  mode: string;
  color: string;
}) {
  const [image, setImage] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setImage("");
    setError("");
    const cue = video.captions!.cues[0];
    if (!isTauri()) return;
    void invoke<string>("subtitle_preview", {
      path: video.path,
      width: video.width,
      height: video.height,
      duration: video.duration,
      mode,
      color,
      plan: video.captions,
      time: cue ? (cue.start + cue.end) / 2 : video.duration / 2,
    })
      .then((result) => {
        if (alive) setImage(result);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [
    video.path,
    video.width,
    video.height,
    video.duration,
    video.captions,
    mode,
    color,
  ]);
  return (
    <>
      {!isTauri() ? (
        <>
          <video
            className="preview-video"
            src={video.url}
            muted
            style={{ objectFit: mode === "fill" ? "cover" : "contain" }}
          />
          {video.captions?.cues[0] && (
            <span
              className="caption-browser-text"
              style={{
                left: `${video.captions.x * 100}%`,
                top: `${video.captions.y * 100}%`,
                fontSize: video.captions.fontSize / 5,
              }}
            >
              {video.captions.cues[0].text}
            </span>
          )}
        </>
      ) : image ? (
        <img
          className="caption-main-frame"
          src={image}
          alt="Processed subtitle preview"
        />
      ) : (
        <div className="caption-frame-loading">
          {error ? (
            <span title={error}>Edit subtitles to check preview</span>
          ) : (
            <LoaderCircle className="spin" size={18} />
          )}
        </div>
      )}
      <span className="caption-frame-badge">Processed sample</span>
    </>
  );
}
