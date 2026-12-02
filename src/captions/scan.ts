import { refineCaptions } from "./refine";
import { subtitlePresence } from "./presence";
import { createWorker, PSM } from "tesseract.js";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { analyzeFrames, type ScanFrame } from "./detection";
export async function scanVideo(
  path: string,
  duration: number,
  progress: (message: string) => void,
  signal: AbortSignal,
  url?: string,
) {
  progress("Extracting frames…");
  const frames = isTauri()
    ? await invoke<ScanFrame[]>("subtitle_frames", { path, duration })
    : await browserFrames(url!, duration, signal);
  if (signal.aborted) throw new DOMException("Scan cancelled", "AbortError");
  progress("Loading local English + Romanian OCR…");
  const base = new URL("/ocr/", location.href).href;
  const worker = await createWorker("eng+ron", 1, {
    workerPath: base + "worker.min.js",
    corePath: base + "core",
    langPath: base,
    cacheMethod: "none",
    workerBlobURL: true,
  });
  let terminated = false;
  const abort = () => {
    if (!terminated) {
      terminated = true;
      void worker.terminate();
    }
  };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) {
    abort();
    throw new DOMException("Scan cancelled", "AbortError");
  }
  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SPARSE_TEXT,
      user_defined_dpi: "150",
    });
    const cues = await analyzeFrames(
      frames.filter((_, i) => i % 2 === 0),
      duration,
      worker,
      (done, total) => progress(`Reading subtitles ${done} / ${total}`),
      signal,
    );
    const detections = subtitlePresence(frames, cues, duration);
    return { cues: await refineCaptions(frames, cues, detections, worker, progress, signal), detections };
  } finally {
    signal.removeEventListener("abort", abort);
    if (!terminated) {
      terminated = true;
      await worker.terminate();
    }
  }
}

async function browserFrames(
  url: string,
  duration: number,
  signal: AbortSignal,
): Promise<ScanFrame[]> {
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.src = url;
  const wait = (name: string) =>
    new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Video frame timed out")),
        15000,
      );
      video.addEventListener(
        name,
        () => {
          clearTimeout(timeout);
          resolve();
        },
        { once: true },
      );
      video.addEventListener(
        "error",
        () => {
          clearTimeout(timeout);
          reject(new Error("Cannot read this video"));
        },
        { once: true },
      );
    });
  try {
    await wait("loadedmetadata");
    const canvas = document.createElement("canvas");
    canvas.width = 960;
    canvas.height =
      Math.round((((video.videoHeight * 0.45) / video.videoWidth) * 960) / 2) *
      2;
    const ctx = canvas.getContext("2d")!;
    const frames: ScanFrame[] = [];
    for (let time = 0; time < Math.min(duration, 600); time += 0.125) {
      if (signal.aborted)
        throw new DOMException("Scan cancelled", "AbortError");
      const seeking = wait("seeked");
      video.currentTime = Math.max(0.001, Math.min(time, duration - 0.01));
      await seeking;
      ctx.drawImage(
        video,
        0,
        video.videoHeight * 0.55,
        video.videoWidth,
        video.videoHeight * 0.45,
        0,
        0,
        canvas.width,
        canvas.height,
      );
      frames.push({
        time,
        image: canvas.toDataURL(),
        width: canvas.width,
        height: canvas.height,
      });
    }
    return frames;
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}
