import ffmpeg from "ffmpeg-static";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const source = readFileSync("src-tauri/src/lib.rs", "utf8");
const foreground = source.match(/let foreground =\s*"([^"]+)"/)[1];
const solid = source
  .match(/format!\(\s*"(\[0:v:0\]\{foreground\}[^"\n]+)"/)[1]
  .replace("{foreground}", foreground)
  .replace("{}", "112233");
const blur = source
  .match(/format!\(\s*"(\[0:v:0\]split[^"\n]+)"/)[1]
  .replace("{foreground}", foreground);
const fill = source.match(/const FILL_FILTER: &str =\s*"([^"]+)"/)[1];
const directory = mkdtempSync(join(tmpdir(), "adshift-test-"));
const fixture = join(tmpdir(), "adshift-fixture.mp4");
function run(args) {
  return execFileSync(
    ffmpeg,
    ["-hide_banner", "-loglevel", "error", "-y", ...args],
    { maxBuffer: 20 * 1024 * 1024 },
  );
}
try {
  run([
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=1080x1350:rate=12",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440",
    "-t",
    "0.5",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    fixture,
  ]);
  // Keep the browser subtitle tests reproducible on a fresh checkout.
  run([
    "-f", "lavfi", "-i", "color=c=0x6b777d:s=720x900:r=12",
    "-vf", "drawtext=fontfile=resources/Montserrat-Bold.ttf:text='CLEAR SUBTITLES':fontcolor=white:fontsize=44:borderw=2:bordercolor=black:x=(w-text_w)/2:y=h-65",
    "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    join(tmpdir(), "adshift-caption-fixture.mp4"),
  ]);
  for (const [mode, filter] of [
    ["blur", blur],
    ["solid", solid],
    ["fill", fill],
  ]) {
    const output = join(directory, `${mode}.mp4`);
    run([
      "-i",
      fixture,
      "-filter_complex",
      filter,
      "-map",
      "[out]",
      "-map",
      "0:a:0?",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      output,
    ]);
    let metadata = "";
    try {
      execFileSync(ffmpeg, ["-hide_banner", "-i", output], { stdio: "pipe" });
    } catch (e) {
      metadata = e.stderr.toString();
    }
    assert.match(metadata, /1080x1920/);
    assert.match(metadata, /Audio: aac/);
    if (mode === "fill") {
      // Compare the entire exported frame against an independently scaled,
      // centered crop, including its top and bottom rows (no padded bars).
      const expected = run([
        "-i",
        fixture,
        "-frames:v",
        "1",
        "-vf",
        "scale=-2:1920,crop=1080:1920,scale=108:192",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ]);
      const actual = run([
        "-i",
        output,
        "-frames:v",
        "1",
        "-vf",
        "scale=108:192",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ]);
      assert.equal(actual.length, expected.length);
      const difference =
        expected.reduce(
          (sum, value, i) => sum + Math.abs(value - actual[i]),
          0,
        ) / expected.length;
      assert.ok(difference < 12, `Fill crop mismatch: ${difference}`);
      console.log(
        `fill: 1080×1920, AAC audio, full-frame centered crop without bars (mean pixel difference ${difference.toFixed(2)}).`,
      );
      continue;
    }
    // The center of each padded output must preserve all foreground edges.
    const original = run([
      "-i",
      fixture,
      "-frames:v",
      "1",
      "-vf",
      "scale=108:135",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ]);
    const center = run([
      "-i",
      output,
      "-frames:v",
      "1",
      "-vf",
      "crop=1080:1350:0:284,scale=108:135",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ]);
    const difference =
      original.reduce((sum, value, i) => sum + Math.abs(value - center[i]), 0) /
      original.length;
    assert.ok(difference < 12, `Foreground mismatch: ${difference}`);
    console.log(
      `${mode}: 1080×1920, AAC audio, foreground preserved (mean pixel difference ${difference.toFixed(2)}).`,
    );
  }
  console.log(`Fixture: ${fixture}`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
