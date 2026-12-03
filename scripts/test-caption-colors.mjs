import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import ffmpeg from "ffmpeg-static";
const work = mkdtempSync(join(tmpdir(), "adshift-colors-"));
const run = (args) =>
  execFileSync(ffmpeg, ["-v", "error", "-y", ...args], { maxBuffer: 40e6 });
const colors = [
  "white",
  "cyan",
  "yellow",
  "red",
  "lime",
  "magenta",
  "blue",
  "orange",
  "black",
];
const cases = [
  ...colors.map((color) => ({ color })),
  { color: "red", background: "0x16458b" },
  { color: "lime", background: "0x6a221b" },
  { color: "black", background: "0xe8e1cd" },
  { color: "white", background: "black" },
  { color: "cyan", scale: 1.5 },
  { color: "white", outline: 8 },
  { color: "black", outline: 8 },
];
try {
  for (const [index, fixture] of cases.entries()) {
    const { color } = fixture;
    const source = join(work, `color-${index}.mp4`),
      out = join(work, `out-${index}.mp4`),
      plan = join(work, `plan-${index}.json`);
    const bg =
      fixture.background ?? (color === "black" ? "0xb8c1c8" : "0x64737e");
    run([
      "-f",
      "lavfi",
      "-i",
      `color=c=${bg}:s=720x900:r=12`,
      "-vf",
      `drawbox=x=330:y=700:w=20:h=16:color=white:t=fill,drawtext=fontfile=resources/Montserrat-Bold.ttf:text='ALB':fontcolor=white:fontsize=32:borderw=${fixture.outline ?? 3}:bordercolor=black:x=225:y=830,drawtext=fontfile=resources/Montserrat-Bold.ttf:text='TEXT':fontcolor=${color}:fontsize=32:borderw=${fixture.outline ?? 3}:bordercolor=${color === "black" ? "white" : "black"}:x=305:y=830${fixture.scale ? ",scale=1080:1350" : ""}`,
      "-t",
      "0.7",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      source,
    ]);
    if (index < colors.length) {
      const scan = join(work, `scan-${index}.mp4`);
      execFileSync(
        process.execPath,
        [
          "scripts/relocate-subtitles.mjs",
          source,
          "--scan-only",
          "--out",
          scan,
        ],
        { stdio: "pipe" },
      );
      const detected = JSON.parse(
        readFileSync(scan.replace(/\.mp4$/, ".captions.json")),
      );
      assert.ok(
        detected.cues.some((cue) => /TEXT/.test(cue.text)),
        color + ": automatic OCR missed the colored word",
      );
    }
    const words = [
      {
        text: "ALB",
        confidence: 95,
        x: 225 / 720,
        y: 830 / 900,
        w: 70 / 720,
        h: 34 / 900,
      },
      {
        text: "TEXT",
        confidence: 95,
        x: 305 / 720,
        y: 830 / 900,
        w: 96 / 720,
        h: 34 / 900,
      },
    ];
    writeFileSync(
      plan,
      JSON.stringify({
        enabled: true,
        method: "pixels",
        repair: true,
        x: 0.45,
        y: 0.6,
        fontSize: 48,
        cues: [
          {
            ...words[0],
            text: "ALB TEXT",
            start: 0,
            end: 0.2,
            w: 176 / 720,
            words,
          },
          {
            ...words[0],
            text: "ALB TEXT",
            start: 0.55,
            end: 0.7,
            w: 176 / 720,
            words,
          },
        ],
      }),
    );
    execFileSync(
      process.execPath,
      ["scripts/relocate-subtitles.mjs", source, "--out", out, "--plan", plan],
      { stdio: "pipe" },
    );
    const raw = run([
      "-i",
      out,
      "-vf",
      "crop=450:85:225:1760",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "-",
    ]);
    const channels = [0, 1, 2].map((c) => {
      let n = 0;
      for (let i = c; i < raw.length; i += 3) n += raw[i];
      return n / (raw.length / 3);
    });
    let residual = 0;
    for (let i = 0; i < raw.length; i += 3)
      if (Math.max(...channels.map((v, c) => Math.abs(raw[i + c] - v))) > 55)
        residual++;
    assert.ok(
      residual < 60,
      `${color}: original word pixels remain (${residual})`,
    );
    const palette = {
      white: [255, 255, 255],
      cyan: [0, 255, 255],
      yellow: [255, 255, 0],
      red: [255, 0, 0],
      lime: [0, 255, 0],
      magenta: [255, 0, 255],
      blue: [0, 0, 255],
      orange: [255, 165, 0],
      black: [0, 0, 0],
    };
    const moved = run([
      "-i",
      out,
      "-frames:v",
      "1",
      "-vf",
      "crop=450:250:500:950",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "-",
    ]);
    let styled = 0;
    for (let i = 0; i < moved.length; i += 3)
      if (palette[color].every((v, c) => Math.abs(moved[i + c] - v) < 55))
        styled++;
    assert.ok(styled > 150, color + ": relocated word lost its fill color");
    const marker = run([
      "-i",
      out,
      "-vf",
      "crop=2:2:500:1510",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "-",
    ]);
    assert.ok(
      marker.every((v) => v > 215),
      "Product detail outside the subtitles was blurred",
    );
    console.log(
      `${color}${fixture.background ? " on " + fixture.background : ""}${fixture.scale ? " at 1080p" : ""}: original lettering covered across every exported frame`,
    );
  }
} finally {
  if (process.env.ADSHIFT_KEEP_TESTS) console.log("Fixtures:", work);
  else rmSync(work, { recursive: true, force: true });
}
