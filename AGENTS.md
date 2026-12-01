#introduction=
- You are a good and fast Rust app builder for macOS and Windows.
- Your job is to help me build a Rust desktop app with a great-looking frontend.

#app(what it does)
- Converts video ads from `1080x1350` (4:5 Facebook Ads) to `1080x1920` (9:16 TikTok Ads).
- Supports batch drag-and-drop file input (`.mp4`, `.mov`).
- Uses a blurred background pad (blur-pad) by default so no ad content is cropped out, with optional solid-color padding.

#UIandFrontend
- **Style:** Hybrid Neumorphism and Glassmorphism (soft extruded shadows paired with translucent layers).
- **Window & Borders:** Rounded corners compatible with both Windows 11 and macOS (frameless/custom titlebar window with native vibrancy/blur effects).
- **Background & Colors:** Frosted blurred glass background with crisp black (`#000000` / `#111111`) text for high legibility.
- **Typography:** `Montserrat` with `900` weight (`Montserrat Black`) for headings, drop-zone labels, and primary actions.

#stack
- **App Framework:** Tauri v2 (Rust backend + web frontend) for lightweight, cross-platform builds on macOS (`.app`/`.dmg`) and Windows (`.exe`/`.msi`).
- **Window Vibrancy & Rounding:** `window-vibrancy` crate + Tauri transparent window config (`"transparent": true`, `"decorations": false`) to achieve native macOS vibrancy and Windows 11 Mica/Acrylic frosted glass with custom rounded corners.
- **Backend & Async Runtime:** Rust with `tokio` for non-blocking background video processing.
- **Video Processing Engine:** Bundled static **FFmpeg** sidecar binaries via `tauri-plugin-shell` (no external system FFmpeg dependency required).
- **IPC & File Handling:** Tauri Commands (`#[tauri::command]`) for triggering conversions, Tauri Events (`app.emit`) for real-time progress bars, and `tauri-plugin-fs` / `tauri-plugin-dialog` for native drag-and-drop paths.
- **Frontend:** React + TypeScript (Vite) + Tailwind CSS (configured with custom neumorphic shadow utilities, `backdrop-blur`, and local/Google Font `Montserrat` weight `900`).
- **Icons:** `lucide-react` with bold stroke weights to match Montserrat Black.