import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { planPlacement, pixelPlacement } from "../src/captions/layout.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
export function cleanLayer({ plan, width, height, input, work, ff }) {
  const placement = planPlacement(plan, width, height);
  const crop = { ...placement.crop };
  if (!plan.sourceAreaManual) { crop.x = 2; crop.w = width - 4; }
  if (plan.repair) {
    const bottom = Math.min(height - 2, crop.y + crop.h + 16);
    crop.y = Math.max(2, crop.y - 16);
    crop.h = bottom - crop.y;
  }
  const { x, y, w, h } = crop;
  const source = [...(plan.detections ?? []), ...plan.cues];
  const hints = source.flatMap(c =>
    (c.words?.length ? c.words.filter(b => !["mark", "highlight", "accent"].includes(b.text)) : [c])
      .map(b => ({ ...b, start: c.start, end: c.end })));
  const heights = hints.map(b => b.h * height).sort((a,b) => a-b);
  const glyphHeight = heights[Math.floor(heights.length / 2)] ?? 24;
  const letters = text => ["glyph", "word", "mark", "highlight", "accent", "Confirmed subtitle pixels"].includes(text) ? "-" : text.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}]/gu, "").toUpperCase() || "-";
  writeFileSync(join(work, "matte.txt"), `${w} ${h} ${glyphHeight}\n` + hints.map(b =>
    `${b.start} ${b.end} ${b.x * width - x} ${b.y * height - y} ${b.w * width} ${b.h * height} ${b.text === "glyph" ? 1 : 0} ${letters(b.text)}`
  ).join("\n"));
  const core = join(root, "src-tauri/src/caption_matte.rs"), cli = join(root, "scripts/caption-matte.rs");
  const hash = createHash("sha256").update(readFileSync(core)).update(readFileSync(cli)).update(readFileSync(join(root,"src-tauri/src/subtitle_repair.rs"))).digest("hex").slice(0,16);
  const helper = join(tmpdir(), `adshift-matte-${hash}${process.platform === "win32" ? ".exe" : ""}`);
  if (!existsSync(helper)) execFileSync("rustc", ["--edition", "2021", "-O", cli, "-o", helper], { stdio: "pipe" });
  ff(["-y", "-i", input, "-vf", `fps=30:start_time=0,crop=${w}:${h}:${x}:${y}`,
    "-pix_fmt", "rgb24", "-f", "rawvideo", join(work, "source.rgb")]);
  const metadata = execFileSync(helper, [join(work, "matte.txt"), join(work, "source.rgb"), join(work, "layer.rgba"), "0", "30", ...(plan.repair?[join(work,"repair.rgba")]:[])], {encoding:"utf8"}).trim().split("\n").map(line=>line.split(/\s+/).map(Number));
  const [left,top,right,bottom] = metadata[0];
  const bounds = {left:(left+x)/width, top:(top+y)/height, right:(right+x)/width, bottom:(bottom+y)/height};
  unlinkSync(join(work, "source.rgb"));
  if(plan.repair) {
    ff(["-y","-f","rawvideo","-pixel_format","rgba","-video_size",`${w}x${h}`,"-framerate","30","-i",join(work,"repair.rgba"),"-c:v","qtrle",join(work,"repair.mov")]);
    unlinkSync(join(work,"repair.rgba"));
  }
  ff(["-y", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${w}x${h}`, "-framerate", "30",
    "-i", join(work, "layer.rgba"), "-c:v", "qtrle", join(work, "layer.mov")]);
  unlinkSync(join(work, "layer.rgba"));
  const spans = metadata.slice(1);
  return { ...pixelPlacement(plan,bounds,width,height,crop), crop, bounds, spans };
}
