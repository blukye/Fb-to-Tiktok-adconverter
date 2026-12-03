# AdShift

**Updating an existing installation?** Quit AdShift completely before replacing or reinstalling it, then reopen the updated app.

### [⬇ Download AdShift 0.1.4 for macOS (Apple Silicon)](https://github.com/blukye/Fb-to-Tiktok-adconverter/releases/download/v0.1.4/AdShift-macOS-Apple-Silicon.dmg)

Open the downloaded `.dmg` and drag **AdShift** into **Applications**. Requires macOS 12 or later and an Apple Silicon Mac.

### [⬇ Download AdShift 0.1.4 for Windows (64-bit)](https://github.com/blukye/Fb-to-Tiktok-adconverter/releases/download/v0.1.4/AdShift-Windows-x64-Setup.exe)

Open the downloaded `.exe` and follow the setup wizard to install AdShift. An [MSI installer](https://github.com/blukye/Fb-to-Tiktok-adconverter/releases/download/v0.1.4/AdShift-Windows-x64.msi) is also available.

[All releases and downloads](https://github.com/blukye/Fb-to-Tiktok-adconverter/releases)

<details>
<summary>If macOS blocks the app</summary>

The macOS build uses ad-hoc signing and is not Apple-notarized. After attempting to open AdShift, go to **System Settings → Privacy & Security → Open Anyway** to approve it. See [Tauri’s macOS signing guidance](https://v2.tauri.app/distribute/sign/macos/#ad-hoc-signing).

If an earlier download reported that AdShift was damaged, download the current installer again and replace the old application. The app signature and the copy inside the DMG are now verified before publication.

</details>

A local desktop app that converts Facebook video ads to 1080 × 1920 TikTok videos, using Tauri 2, Rust, React, TypeScript, Tailwind, and bundled FFmpeg.

## Run

Install Node.js 22+, Rust, and the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm run setup:ffmpeg
npm run desktop
```

Use `npm run dev` for the browser preview. Local previews and settings work in the browser; native exports and folder selection require the desktop app.

## Use

Drop MP4/MOV files or browse for them. Select a queue row to preview it. Choose blur padding (default), a solid color, or Fill 9:16, balanced or high quality, and an output folder. Convert the batch; progress comes from FFmpeg. Processing is sequential to keep memory use predictable. Videos added during a batch are available for the next export.

Blur and solid modes keep the entire foreground without cropping. Fill 9:16 scales the video to cover the frame and crops the edges from the center, removing all padding; the preview shows the same crop. Blurred padding fills the vertical frame. Exports use H.264 video, optional AAC audio, yuv420p, and faststart. Audio is re-encoded. Output names end in `_9x16.mp4`; numeric suffixes avoid overwrites. Stop export removes incomplete output and leaves completed exports intact. Failed or cancelled files can be retried. Originals remain untouched.

Open the Settings button beside Help to customize the interface accent using the color wheel or hex field, and choose where converted ads are saved. The save folder can also be changed in the export panel. Accent changes affect the interface; video padding uses its own color setting. Settings persist locally. Media is never uploaded. The default output is Videos/AdShift (Downloads fallback). The sample illustration is a placeholder; add your own video to preview it.

## Build

```sh
npm run setup:ffmpeg
npm run bundle
```

Build on the destination OS. macOS creates `.app` and `.dmg`; Windows creates NSIS `.exe` and `.msi`. Outputs are in `src-tauri/target/release/bundle/`. The GitHub Actions workflow builds macOS and Windows artifacts. macOS builds use ad-hoc signing; `npm run bundle` verifies the app, its bundled executables, and the app inside each DMG. macOS builds are not Apple-notarized, and Windows installers are unsigned. Apple-trusted distribution requires a Developer ID Application certificate and notarization; see the [Tauri signing guide](https://v2.tauri.app/distribute/sign/macos/).

`setup:ffmpeg` copies the host executable from `ffmpeg-static` to the Tauri sidecar directory with its Rust target suffix. Run it again when changing machines/architecture. Cross-compilation requires a matching target binary. System FFmpeg is not required at runtime.

## Verify

```sh
npm run build
cargo test --release --manifest-path src-tauri/Cargo.toml
node scripts/test-video.mjs
node scripts/test-caption-edges.mjs
node scripts/test-caption-marks.mjs
node scripts/test-caption-video.mjs
node scripts/test-caption-colors.mjs
node scripts/test-caption-detection.mjs
npx playwright test --workers=1
```

The video check generates `adshift-fixture.mp4` in the system temporary folder and tests all three Rust export filter graphs. The UI test expects that fixture, a Vite server on port 1420, and Chrome installed.

The color regression checks automatic detection of nine fill colors and 18 export cases covering light/dark/colored backgrounds, thick outlines, short OCR gaps, stacked subtitle lines, and 1080p input. It checks every exported frame for source-letter remnants, checks relocated colors, and verifies that product detail outside the subtitles stays clear. It runs in both platform builds.

To download and retest the four reference Facebook ads locally, install yt-dlp and run:

```sh
node scripts/test-real-subtitles.mjs output/ad-tests --prepare
```

This creates fresh scans and exports in a new local subfolder and writes a timestamped residual-word report. It checks near caption starts and ends as well as midpoints, using an existing reference scan when available so a missed detection cannot silently remove a test case. The footage is not committed or uploaded. These sampled OCR checks complement the frame-by-frame synthetic tests and visual review.

Add `--dense` to check the repaired area at 30 frames per second throughout the reference caption intervals, including short captions. This longer check skips the old exports and requires residual OCR words to have a plausible size for the original lettering, avoiding tiny texture readings.

## Third-party notices

Montserrat is bundled locally (SIL Open Font License). Lucide icons use ISC. FFmpeg builds supplied by `ffmpeg-static` include GPL components, including libx264. Consult the package licenses, [binary provider and corresponding source](https://github.com/eugeneware/ffmpeg-static), and [FFmpeg licensing](https://ffmpeg.org/legal.html) before distribution. Include required notices and corresponding source when distributing binaries.


## Lift burned-in subtitles

Select a video and click **Lift subtitles**. Detection starts automatically for a video without saved captions, using local English/Romanian OCR. Reopening an edited video reuses its saved plan so text corrections and placement are preserved; **Rescan subtitles** runs a fresh scan when needed. Closing the editor cancels its scan. **Original style** extracts connected letter shapes on every rendered frame at 30 fps. It follows neighboring letters through complete words even when an OCR sample misses the beginning or end of a sentence. The fill colors and letter shapes come from the source; a clean dark outline is drawn around them instead of copying background pixels. Purple highlight shapes are kept separately. Source extraction is automatic, and frames without confirmed lettering are left unchanged.

The editor opens in **Layout guide** mode with a draggable box labeled **text**. **Top**, **Height**, **Width**, and **Left** control this destination box in the 9:16 output. Subtitles fit inside the box while preserving their proportions. These controls never crop or move the source detection area; detection remains automatic. Changing the box or time slider does not start a video render. Click **Render preview** to inspect a real frame; further adjustments return to the guide. Only one preview request runs at a time.

Detached marks are checked against neighboring frames to reject moving reflections. When a complete OCR word matches the observed letters one to one, impossible accent positions are rejected without relying on OCR to supply Romanian marks. The longest actual foreground, including its outline and marks, determines export fitting. Preview runs the same extraction and fitting as export; preparing this layer can take a few seconds on the first render. The edge regression check includes deliberately narrowed OCR bounds, and the other caption checks cover Romanian marks, small words, destination placement, and purple highlight blocks.

Rebuilt text wraps using the bundled font’s measured advance widths and the selected sentence width. Regenerate those widths with `npm run setup:font-metrics` when changing the bundled font (also runs before production builds). Subtitle pixel presence is sampled at 8 fps; OCR remains at 4 fps.

Move the new text with the position controls to keep the product clear. The approximate lower/right overlay guide is not a guaranteed TikTok safe zone: caption length, anchors, and device layouts vary. With **Repair original subtitle area** enabled, a local repair follows the letters and highlight boxes instead of smearing one wide rectangle across the picture. It fills from nearby background colors with soft edges and holds confirmed masks through missed detections. Surrounding footage stays untouched. Hidden background detail is estimated, so check complex moving scenes and turn repair off if preferred. Masks work best with bright outlined subtitles; other text styles may need **Rebuild text**, which exposes editable OCR text and timing. OCR is imperfect and must be reviewed. Subtitle plans apply per video and are not persisted across app restarts.

A processed sample is a still; the exported MP4 contains the original moving footage and audio. Apply the plan, then click Convert to create a new export. Existing exports remain intact.

A standalone script uses the same detector and Rust foreground extractor:

```sh
npm run subtitles -- "/path/ad.mp4" --out "/path/ad_safe.mp4" --y 0.65
```

This produces the MP4, a preview JPG, and a `.captions.json` file. `--scan-only` writes a plan without rendering. Edit its region, x/y position, or (for `--method text`) caption text/times, then rerun with `--plan path.captions.json` and a new output name. `--x`, `--y`, `--size`, and `--no-repair` customize placement and cleanup. Outputs are never overwritten. The script runs with Node.js 24+ and the Rust toolchain after `npm ci` (the desktop app does not require Rust to be installed); FFmpeg and OCR models come from the installed packages, and no footage is uploaded.

Tesseract.js and language data use Apache-2.0; the bundled subtitle font uses SIL OFL (see `resources/OFL-Montserrat.txt`).
