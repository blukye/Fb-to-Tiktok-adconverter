import ffmpeg from "ffmpeg-static";
import { copyFile, chmod, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const target = execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(
  /host: (.+)/,
)?.[1];
if (!target || !ffmpeg)
  throw new Error("FFmpeg is not available for this host.");
await mkdir("src-tauri/binaries", { recursive: true });
const destination = join(
  "src-tauri/binaries",
  `ffmpeg-${target}${process.platform === "win32" ? ".exe" : ""}`,
);
await copyFile(ffmpeg, destination);
await chmod(destination, 0o755);
console.log(`Bundled FFmpeg for ${target}`);
