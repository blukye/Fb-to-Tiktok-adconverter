import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") {
  console.log("macOS signature verification is only needed on macOS.");
  process.exit(0);
}
const root = fileURLToPath(new URL("../", import.meta.url));
const config = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const target = process.env.CARGO_TARGET_DIR
  ? resolve(process.env.CARGO_TARGET_DIR)
  : join(root, "src-tauri/target");
const bundle = process.argv[2] ? resolve(process.argv[2]) : join(target, "release/bundle");
const appName = config.productName + ".app";
const app = join(bundle, "macos", appName);
const run = (command, args) => execFileSync(command, args, { encoding: "utf8", stdio: "pipe" });
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");

function verify(path) {
  if (!existsSync(join(path, "Contents/_CodeSignature/CodeResources")))
    throw new Error(`Missing signed resource seal: ${path}`);
  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", path]);
  const executable = run("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleExecutable", join(path, "Contents/Info.plist")]).trim();
  for (const name of readdirSync(join(path, "Contents/MacOS"))) {
    const binary = join(path, "Contents/MacOS", name);
    if (statSync(binary).isFile()) run("codesign", ["--verify", "--strict", "--verbose=2", binary]);
  }
  return [
    digest(join(path, "Contents/MacOS", executable)),
    digest(join(path, "Contents/Info.plist")),
    digest(join(path, "Contents/_CodeSignature/CodeResources")),
  ];
}

const built = verify(app);
console.log("Built app and bundled executables: signatures valid.");
const dmgDir = join(bundle, "dmg");
const images = readdirSync(dmgDir).filter(name => name.endsWith(".dmg"));
if (!images.length) throw new Error("No DMG installer found to verify.");
for (const name of images) {
  const mount = mkdtempSync(join(tmpdir(), "adshift-installer-check-"));
  let attached = false;
  try {
    run("hdiutil", ["verify", join(dmgDir, name)]);
    run("hdiutil", ["attach", join(dmgDir, name), "-readonly", "-nobrowse", "-mountpoint", mount]);
    attached = true;
    const packaged = verify(join(mount, appName));
    if (packaged.some((hash, i) => hash !== built[i]))
      throw new Error(`${name} does not contain the current verified app.`);
    console.log(`${name}: checksum, packaged signatures, and app contents verified.`);
  } finally {
    if (attached) run("hdiutil", ["detach", mount]);
    rmSync(mount, { recursive: true, force: true });
  }
}
console.log("Signing integrity is valid. Apple notarization is a separate distribution requirement.");
