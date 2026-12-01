#!/usr/bin/env node
import { fittedText, wrapLines } from "../src/captions/text-layout.ts";
import ffmpeg from "ffmpeg-static";
import { sentenceBounds } from "../src/captions/layout.ts";
import { createWorker, PSM } from "tesseract.js";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  copyFileSync,
  rmSync,
  mkdirSync,
  openSync,
  closeSync,
  unlinkSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve, basename, extname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  analyzeFrames,
  defaultPlan,
  detectedRegion,
} from "../src/captions/detection.ts";
import { subtitlePresence } from "../src/captions/presence.ts";
import { cleanLayer } from "./clean-subtitles.mjs";
const args = process.argv.slice(2);
if (!args[0] || args.includes("--help")) {
  console.log(
    "Usage: npm run subtitles -- input.mp4 [--out output.mp4] [--scan-only] [--plan edited.captions.json] [--y 0.65] [--x 0.45] [--size 48] [--no-repair] [--method pixels|text]\nScans English/Romanian burned-in captions locally. Edit the JSON text/times and rerun with --plan. Output is always centered-fill 1080×1920. Existing outputs are never overwritten.",
  );
  process.exit(0);
}
const value = (flag, fallback) =>
  args.includes(flag) ? args[args.indexOf(flag) + 1] : fallback;
const input = resolve(args[0]);
const out = resolve(
  value(
    "--out",
    join(
      dirname(input),
      basename(input, extname(input)) + "_subtitles-safe.mp4",
    ),
  ),
);
const planFile = value("--plan", null);
const planPath = planFile ? resolve(planFile) : null;
const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
await import("./setup-ocr.mjs");
if (!existsSync(input)) throw new Error("Input video does not exist.");
if (existsSync(out) && !args.includes("--scan-only"))
  throw new Error("Output already exists; choose a different --out filename.");
mkdirSync(dirname(out), { recursive: true });
function ff(args, options = {}) {
  return execFileSync(
    ffmpeg,
    ["-hide_banner", "-loglevel", "error", "-nostdin", ...args],
    { maxBuffer: 24 * 1024 * 1024, ...options },
  );
}
let info = "";
try {
  execFileSync(ffmpeg, ["-hide_banner", "-i", input], { stdio: "pipe" });
} catch (e) {
  info = e.stderr.toString();
}
const dimensions = info.match(/Video:.*? (\d{2,5})x(\d{2,5})/);
const timing = info.match(/Duration: (\d+):(\d+):(\d+\.\d+)/);
if (!dimensions || !timing) throw new Error("Could not read video metadata.");
const width = Number(dimensions[1]),
  height = Number(dimensions[2]),
  duration =
    Number(timing[1]) * 3600 + Number(timing[2]) * 60 + Number(timing[3]);
if (duration > 600) throw new Error("Scan clips up to 10 minutes.");
const work = mkdtempSync(join(tmpdir(), "adshift-caption-script-"));
let worker;
let ownsOutput = false,
  rendered = false;
const clock = (t) => {
  const cs = Math.round(t * 100);
  return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
};
function ass(plan) {
  const style = fittedText(plan);
  let result = `[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Lift,Montserrat,${style.font},&H00FFFFFF,&H00FFFFFF,&H00111111,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,100,200,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  for (const c of plan.cues) {
    const clean = c.text
      .replaceAll("\\", "／")
      .replaceAll("{", "(")
      .replaceAll("}", ")");
    const lines = wrapLines(clean, style.font, style.width);
    result += `Dialogue: 0,${clock(c.start)},${clock(c.end)},Lift,,0,0,0,,{\\an${style.alignment}\\pos(${style.x},${style.y})}${lines.join("\\N")}\n`;
  }
  return result;
}
function repairFilter(bounds, pad = 4) {
  const x = Math.max(1, Math.min(width - 4, Math.floor(bounds.left * width - pad))),
    y = Math.max(1, Math.min(height - 4, Math.floor(bounds.top * height - pad))),
    right = Math.max(x + 2, Math.min(width - 2, Math.ceil(bounds.right * width + pad))),
    bottom = Math.max(y + 2, Math.min(height - 2, Math.ceil(bounds.bottom * height + pad)));
  return `delogo=x=${x}:y=${y}:w=${right-x}:h=${bottom-y}`;
}
try {
  let plan = planPath
    ? JSON.parse(readFileSync(planPath, "utf8"))
    : defaultPlan();
  if (!planPath) {
    console.log("Extracting subtitle frames…");
    ff([
      "-i",
      input,
      "-vf",
      "fps=8:start_time=0,crop=iw:trunc(ih*0.45/2)*2:0:ih-oh,scale=960:-2",
      "-frames:v",
      "4800",
      "-compression_level",
      "1",
      join(work, "frame-%06d.png"),
    ]);
    const frames = readdirSync(work)
      .filter((n) => n.endsWith(".png"))
      .sort()
      .map((name, i) => {
        const bytes = readFileSync(join(work, name));
        return {
          time: i / 8,
          image: "data:image/png;base64," + bytes.toString("base64"),
          width: bytes.readUInt32BE(16),
          height: bytes.readUInt32BE(20),
        };
      });
    worker = await createWorker("eng+ron", 1, {
      langPath: join(root, "public/ocr"),
      cacheMethod: "none",
    });
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SPARSE_TEXT,
      user_defined_dpi: "150",
    });
    plan.cues = await analyzeFrames(
      frames.filter((_, i) => i % 2 === 0),
      duration,
      worker,
      (done, total) => {
        if (done % 20 === 0 || done === total)
          console.log(`OCR ${done}/${total}`);
      },
    );
    plan.detections = subtitlePresence(frames, plan.cues, duration);
    plan.region = detectedRegion(
      plan.detections.length ? plan.detections : plan.cues,
    );
    await worker.terminate();
    worker = null;
  }
  plan.method = value("--method", plan.method ?? "text");
  plan.y = Number(value("--y", plan.y));
  plan.x = Number(value("--x", plan.x));
  plan.fontSize = Number(value("--size", plan.fontSize));
  if (args.includes("--no-repair")) plan.repair = false;
  if (
    !Number.isFinite(plan.y) ||
    (!plan.destination && (plan.y < 0.12 || plan.y > 0.75)) ||
    !Number.isFinite(plan.x) ||
    (!plan.destination && (plan.x < 0.15 || plan.x > 0.85)) ||
    (plan.destination &&
      (![
        plan.destination.x,
        plan.destination.y,
        plan.destination.w,
        plan.destination.h,
      ].every(Number.isFinite) ||
        plan.destination.x < 0 ||
        plan.destination.y < 0 ||
        plan.destination.w < 0.1 ||
        plan.destination.h < 0.015 ||
        plan.destination.x + plan.destination.w > 1.00001 ||
        plan.destination.y + plan.destination.h > 1.00001)) ||
    (plan.maxWidth != null &&
      (!Number.isFinite(plan.maxWidth) ||
        plan.maxWidth < 0.3 ||
        plan.maxWidth > 0.94)) ||
    plan.fontSize < 24 ||
    plan.fontSize > 80 ||
    !plan.cues.length ||
    plan.cues.some(
      (c) =>
        ![c.start, c.end, c.x, c.y, c.w, c.h].every(Number.isFinite) ||
        c.start < 0 ||
        c.end <= c.start ||
        c.end > duration + 0.5 ||
        c.x < 0 ||
        c.y < 0 ||
        c.w <= 0 ||
        c.h <= 0 ||
        c.x + c.w > 1.001 ||
        c.y + c.h > 1.001 ||
        !c.text.trim(),
    )
  )
    throw new Error(
      "No reliable captions or invalid plan. Review the text and bounding boxes.",
    );
  const sidecar = out.replace(/\.mp4$/i, "") + ".captions.json";
  if (!existsSync(sidecar))
    writeFileSync(sidecar, JSON.stringify(plan, null, 2), { flag: "wx" });
  else if (!planPath)
    throw new Error(
      "A caption plan already exists. Use --plan to reuse it or choose another --out filename.",
    );
  console.log(`${plan.cues.length} captions. Review/edit: ${sidecar}`);
  if (!args.includes("--scan-only")) {
    writeFileSync(join(work, "captions.ass"), ass(plan));
    copyFileSync(
      join(root, "resources/Montserrat-Bold.ttf"),
      join(work, "Montserrat-Bold.ttf"),
    );
    let graph = "",
      stream = "[0:v:0]";
    if (plan.repair) {
      graph += `${stream}${repairFilter(sentenceBounds(plan), Math.max(width * 0.018, 7))}[repair];`;
      stream = "[repair]";
    }
    const base = readFileSync(join(root, "src-tauri/src/lib.rs"), "utf8").match(
      /const FILL_FILTER: &str =\s*"([^"]+)"/,
    )[1];
    graph +=
      base.replace("[0:v:0]", stream).replace(/\[out\]$/, "[framed]") +
      ";[framed]subtitles=filename=captions.ass:fontsdir=.[out]";
    if (plan.method === "pixels") {
      const placement = cleanLayer({ plan, width, height, input, work, ff });
      console.log("Subtitle placement: " + JSON.stringify(placement));
      const { x, y, w, h } = placement.crop;
      if (!placement.spans.length) graph = base;
      else {
        const layerW = placement.layerWidth;
        let repaired = "",
          stream = "[pixbase]";
        if (plan.repair) {
          repaired = `${stream}${repairFilter(placement.bounds)}[pixclean];`;
          stream = "[pixclean]";
        }
        const framed =
          repaired +
          base.replace("[0:v:0]", stream).replace(/\[out\]$/, "[pixframed];");
        graph = framed.replaceAll("[pixbase]", "[0:v:0]") +
          `movie=filename=layer.mov,scale=${layerW}:-2[pixlayer];` +
          `[pixframed][pixlayer]overlay=x=${placement.destX}:y=${placement.destY}:format=auto:eof_action=pass[out]`;
      }
    }
    writeFileSync(join(work, "filter.ffgraph"), graph);
    console.log("Rendering captions and repairing the original text boxes…");
    closeSync(openSync(out, "wx"));
    ownsOutput = true;
    ff(
      [
        "-y",
        "-i",
        input,
        "-filter_complex_script",
        "filter.ffgraph",
        "-map",
        "[out]",
        "-map",
        "0:a:0?",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        out,
      ],
      { cwd: work, stdio: "inherit" },
    );
    rendered = true;
    const preview = out.replace(/\.mp4$/i, "") + ".preview.jpg";
    if (!existsSync(preview))
      ff([
        "-ss",
        String((plan.cues[0].start + plan.cues[0].end) / 2),
        "-i",
        out,
        "-frames:v",
        "1",
        preview,
      ]);
    console.log(`Video: ${out}\nPreview: ${preview}`);
  }
} finally {
  if (ownsOutput && !rendered && existsSync(out)) unlinkSync(out);
  if (worker) await worker.terminate();
  rmSync(work, { recursive: true, force: true });
}
