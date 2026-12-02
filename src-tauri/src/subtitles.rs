use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri_plugin_shell::ShellExt;
#[path = "caption_matte.rs"]
mod caption_matte;
#[path = "subtitle_repair.rs"]
mod subtitle_repair;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordBox {
    pub text: String,
    pub confidence: f64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    pub start: f64,
    pub end: f64,
    pub text: String,
    #[serde(default)]
    pub confidence: f64,
    #[serde(default)]
    pub words: Vec<WordBox>,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}
#[derive(Clone, Deserialize)]
pub struct Region {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub enabled: bool,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub region: Option<Region>,
    #[serde(default)]
    pub source_area_manual: bool,
    #[serde(default)]
    pub destination: Option<Region>,
    pub cues: Vec<Cue>,
    #[serde(default)]
    pub detections: Option<Vec<Cue>>,
    pub x: f64,
    pub y: f64,
    pub font_size: u32,
    #[serde(default)]
    pub max_width: Option<f64>,
    pub repair: bool,
}
pub struct Work(pub PathBuf);
static NEXT: AtomicU64 = AtomicU64::new(0);
impl Work {
    pub fn new() -> Result<Self, String> {
        let root = std::env::temp_dir().join(format!(
            "adshift-captions-{}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_nanos(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).map_err(|e| e.to_string())?;
        Ok(Self(root))
    }
}
impl Drop for Work {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
pub fn validate(plan: &Plan, duration: f64, width: u32, height: u32) -> Result<(), String> {
    if !plan.enabled {
        return Ok(());
    }
    if !duration.is_finite() || duration <= 0. {
        return Err("Invalid video duration".into());
    }
    if width < 16
        || height < 16
        || plan.cues.is_empty()
        || plan.cues.len() > 2400
        || plan.detections.as_ref().is_some_and(|d| d.len() > 4800)
        || !(24..=80).contains(&plan.font_size)
        || plan
            .max_width
            .is_some_and(|w| !w.is_finite() || !(0.3..=0.94).contains(&w))
        || !plan.x.is_finite()
        || !plan.y.is_finite()
        || (plan.destination.is_none() && !(0.15..=0.85).contains(&plan.x))
        || (plan.destination.is_none() && !(0.12..=0.75).contains(&plan.y))
    {
        return Err("Invalid subtitle layout. Scan and review the subtitles first.".into());
    }
    if let Some(b) = &plan.destination {
        if ![b.x, b.y, b.w, b.h].iter().all(|n| n.is_finite())
            || b.x < 0.
            || b.y < 0.
            || b.w < 0.1
            || b.h < 0.015
            || b.x + b.w > 1.00001
            || b.y + b.h > 1.00001
        {
            return Err("Invalid moved text box".into());
        }
    }
    if let Some(method) = &plan.method {
        if !["pixels", "text"].contains(&method.as_str()) {
            return Err("Invalid subtitle method".into());
        }
    }
    if let Some(r) = &plan.region {
        if ![r.x, r.y, r.w, r.h].iter().all(|n| n.is_finite())
            || r.x < 0.
            || r.y < 0.
            || r.w < 0.1
            || r.h < 0.02
            || r.x + r.w > 1.
            || r.y + r.h > 1.
        {
            return Err("Invalid source subtitle area".into());
        }
    }
    for c in plan.cues.iter().chain(plan.detections.iter().flatten()) {
        if c.words.len() > 80 || !c.confidence.is_finite() {
            return Err("Invalid text detections".into());
        }
        for word in &c.words {
            if ![word.x, word.y, word.w, word.h, word.confidence]
                .iter()
                .all(|n| n.is_finite())
                || word.x < 0.
                || word.y < 0.
                || word.w <= 0.
                || word.h <= 0.
                || word.x + word.w > 1.001
                || word.y + word.h > 1.001
            {
                return Err("Invalid word detection".into());
            }
        }
        if ![c.start, c.end, c.x, c.y, c.w, c.h]
            .iter()
            .all(|n| n.is_finite())
            || c.start < 0.
            || c.end <= c.start
            || c.end > duration + 0.5
            || c.text.len() > 2000
            || c.text.trim().is_empty()
            || c.x < 0.
            || c.y < 0.
            || c.w <= 0.
            || c.h <= 0.
            || c.x + c.w > 1.001
            || c.y + c.h > 1.001
        {
            return Err("Invalid subtitle cue or timing.".into());
        }
    }
    Ok(())
}
fn clock(t: f64) -> String {
    let cs = (t * 100.).round() as u64;
    format!(
        "{}:{:02}:{:02}.{:02}",
        cs / 360000,
        (cs / 6000) % 60,
        (cs / 100) % 60,
        cs % 100
    )
}
fn font_width(text: &str, font: u32) -> f64 {
    static WIDTHS: std::sync::OnceLock<std::collections::HashMap<String, f64>> =
        std::sync::OnceLock::new();
    let widths = WIDTHS.get_or_init(|| {
        serde_json::from_str(include_str!("../../resources/font-metrics.json"))
            .expect("Bundled font metrics")
    });
    text.chars()
        .map(|c| widths.get(&c.to_string()).copied().unwrap_or(0.7) * font as f64 * 1.03)
        .sum()
}
fn wrap(text: &str, font: u32, width: f64) -> String {
    let mut lines = Vec::new();
    let mut line = String::new();
    for word in text.split_whitespace() {
        let next = if line.is_empty() {
            word.to_string()
        } else {
            format!("{line} {word}")
        };
        if font_width(&next, font) <= width {
            line = next;
            continue;
        }
        if !line.is_empty() {
            lines.push(std::mem::take(&mut line));
        }
        for c in word.chars() {
            if !line.is_empty() && font_width(&format!("{line}{c}"), font) > width {
                lines.push(std::mem::take(&mut line));
            }
            line.push(c);
        }
    }
    if !line.is_empty() {
        lines.push(line);
    }
    lines.join("\\N").replace('{', "(").replace('}', ")")
}
fn fitted_text(plan: &Plan) -> (u32, f64, u32, u32, u32) {
    if let Some(b) = &plan.destination {
        let width = (b.w * 1080. - 16.).max(16.);
        let height = (b.h * 1920. - 16.).max(16.);
        let longest = plan
            .cues
            .iter()
            .map(|c| font_width(&c.text.split_whitespace().collect::<Vec<_>>().join(" "), 1))
            .fold(1_f64, f64::max);
        (
            (width / longest).min(height / 1.4).floor().max(1.) as u32,
            width,
            ((b.x + b.w / 2.) * 1080.).round() as u32,
            ((b.y + b.h / 2.) * 1920.).round() as u32,
            5,
        )
    } else {
        (
            plan.font_size,
            (plan.max_width.unwrap_or(0.8) * 1080.)
                .min(2. * (plan.x * 1080. - 24.).min(1080. - 24. - plan.x * 1080.))
                - 8.,
            (plan.x * 1080.).round() as u32,
            (plan.y * 1920.).round() as u32,
            2,
        )
    }
}
pub fn ass(plan: &Plan) -> String {
    let (font, width, cx, cy, alignment) = fitted_text(plan);
    let mut text=format!("[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Lift,Montserrat,{},&H00FFFFFF,&H00FFFFFF,&H00111111,&H80000000,-1,0,0,0,100,100,0,0,1,3,1,2,100,200,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",font);
    for c in &plan.cues {
        let clean = c.text.replace('\\', "／").replace('\r', " ");
        text.push_str(&format!(
            "Dialogue: 0,{},{},Lift,,0,0,0,,{{\\an{}\\pos({},{})}}{}\n",
            clock(c.start),
            clock(c.end),
            alignment,
            cx,
            cy,
            wrap(&clean, font, width)
        ));
    }
    text
}
fn repair_filter(bounds: (f64, f64, f64, f64), width: u32, height: u32, pad: f64) -> String {
    let x = ((bounds.0 * width as f64 - pad).floor() as i64).clamp(1, width as i64 - 4);
    let y = ((bounds.1 * height as f64 - pad).floor() as i64).clamp(1, height as i64 - 4);
    let right = ((bounds.2 * width as f64 + pad).ceil() as i64).clamp(x + 2, width as i64 - 2);
    let bottom = ((bounds.3 * height as f64 + pad).ceil() as i64).clamp(y + 2, height as i64 - 2);
    format!("delogo=x={x}:y={y}:w={}:h={}", right - x, bottom - y)
}
pub fn graph(base: &str, plan: &Plan, width: u32, height: u32) -> String {
    if plan.method.as_deref() == Some("pixels") {
        return pixels_graph(base, plan, width, height);
    }

    let mut graph = String::new();
    let mut input = "[0:v:0]".to_string();
    if plan.repair {
        graph.push_str(&format!(
            "{input}{}[repair];",
            repair_filter(
                sentence_bounds(plan),
                width,
                height,
                (width as f64 * 0.018).max(7.)
            )
        ));
        input = "[repair]".into();
    }
    let framed = base.replacen("[0:v:0]", &input, 1);
    graph.push_str(framed.strip_suffix("[out]").unwrap_or(&framed));
    graph.push_str("[framed];[framed]subtitles=filename=captions.ass:fontsdir=.[out]");
    graph
}
#[derive(Clone)]
struct InkRect {
    x: i64,
    y: i64,
    w: i64,
    h: i64,
    highlight: bool,
}
#[derive(Clone)]
struct Gate {
    start: f64,
    end: f64,
    ink: Vec<InkRect>,
}
fn median(mut values: Vec<f64>) -> f64 {
    values.sort_by(|a, b| a.total_cmp(b));
    values[values.len() / 2]
}
fn pixel_gates(plan: &Plan, width: u32, height: u32, x: u32, y: u32, w: u32, h: u32) -> Vec<Gate> {
    let source = plan.detections.as_ref().unwrap_or(&plan.cues);
    let mut cues = source
        .iter()
        .filter(|c| {
            c.confidence >= 65. && c.text.chars().filter(|ch| ch.is_alphabetic()).count() >= 3
        })
        .collect::<Vec<_>>();
    cues.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut gates = Vec::new();
    for (index, cue) in cues.iter().enumerate() {
        let neighbors = cues
            .iter()
            .filter(|c| {
                (plan.detections.is_some() && std::ptr::eq(**c, *cue))
                    || (plan.detections.is_none()
                        && c.end >= cue.start - 0.45
                        && c.start <= cue.end + 0.45
                        && (c.y + c.h / 2. - cue.y - cue.h / 2.).abs() < 0.04)
            })
            .collect::<Vec<_>>();
        let mut boxes = Vec::new();
        for c in neighbors {
            let words = c
                .words
                .iter()
                .filter(|b| {
                    b.text != "highlight"
                        && b.text != "accent"
                        && b.text != "word"
                        && b.text != "mark"
                        && b.confidence >= 35.
                        && b.text.chars().filter(|ch| ch.is_alphabetic()).count() >= 2
                })
                .map(|b| (b.x, b.y, b.w, b.h))
                .collect::<Vec<_>>();
            if words.is_empty() {
                boxes.push((c.x, c.y, c.w, c.h));
            } else {
                boxes.extend(words);
            }
        }
        let glyph_h = median(boxes.iter().map(|b| b.3).collect());
        let center_y = median(boxes.iter().map(|b| b.1 + b.3 / 2.).collect());
        let mut bounds = boxes.clone();
        if plan.detections.is_some() {
            for c in cues.iter().filter(|c| {
                c.end >= cue.start - 0.4
                    && c.start <= cue.end + 0.4
                    && (c.y + c.h / 2. - cue.y - cue.h / 2.).abs() < 0.04
            }) {
                bounds.extend(c.words.iter().map(|b| (b.x, b.y, b.w, b.h)));
            }
        }
        let bx = bounds.iter().map(|b| b.0).fold(f64::INFINITY, f64::min);
        let right_edge = bounds.iter().map(|b| b.0 + b.2).fold(0., f64::max);
        let pad_x = (glyph_h * height as f64 * 0.2).max(3.);
        let pad_y = (glyph_h * height as f64 * 0.7).max(3.);
        let left = ((bx * width as f64 - x as f64 - pad_x).floor() as i64).max(0);
        let top =
            (((center_y - glyph_h / 2.) * height as f64 - y as f64 - pad_y).floor() as i64).max(0);
        let right = ((right_edge * width as f64 - x as f64 + pad_x).ceil() as i64).min(w as i64);
        let bottom = (((center_y + glyph_h / 2.) * height as f64 - y as f64 + pad_y).ceil() as i64)
            .min(h as i64);
        let mut start = cue.start;
        let mut end = cue.end;
        if index == 0 && start < 0.3 {
            start = 0.;
        }
        if index > 0 {
            let previous = cues[index - 1];
            let gap = cue.start - previous.end;
            if gap > 0. && gap <= 0.35 {
                start = (previous.end + cue.start) / 2.;
            }
        }
        if let Some(next) = cues.get(index + 1) {
            let gap = next.start - cue.end;
            if gap > 0. && gap <= 0.35 {
                end = (cue.end + next.start) / 2.;
            }
        }
        let mut ink = Vec::new();
        if plan.detections.is_some() {
            for c in cues
                .iter()
                .filter(|c| c.end >= cue.start - 0.125 && c.start <= cue.end + 0.125)
            {
                for b in c.words.iter().filter(|b| {
                    b.text != "highlight"
                        && (b.text != "mark" || std::ptr::eq(*c, *cue))
                        && (b.text != "glyph" || !c.words.iter().any(|b| b.text == "word"))
                }) {
                    let ix = ((b.x * width as f64 - x as f64 - 2.).floor() as i64).max(0);
                    let iy = ((b.y * height as f64 - y as f64 - 2.).floor() as i64).max(0);
                    let ir =
                        (((b.x + b.w) * width as f64 - x as f64 + 2.).ceil() as i64).min(w as i64);
                    let ib =
                        (((b.y + b.h) * height as f64 - y as f64 + 2.).ceil() as i64).min(h as i64);
                    if ir > ix && ib > iy {
                        ink.push(InkRect {
                            x: ix,
                            y: iy,
                            w: ir - ix,
                            h: ib - iy,
                            highlight: b.text == "highlight",
                        });
                    }
                }
            }
            for c in cues
                .iter()
                .filter(|c| c.end >= cue.start - 0.25 && c.start <= cue.end + 0.25)
            {
                for b in c.words.iter().filter(|b| b.text == "highlight") {
                    let ix = ((b.x * width as f64 - x as f64 - 2.).floor() as i64).max(0);
                    let iy = ((b.y * height as f64 - y as f64 - 2.).floor() as i64).max(0);
                    let ir =
                        (((b.x + b.w) * width as f64 - x as f64 + 2.).ceil() as i64).min(w as i64);
                    let ib =
                        (((b.y + b.h) * height as f64 - y as f64 + 2.).ceil() as i64).min(h as i64);
                    if ir > ix && ib > iy {
                        ink.push(InkRect {
                            x: ix,
                            y: iy,
                            w: ir - ix,
                            h: ib - iy,
                            highlight: b.text == "highlight",
                        });
                    }
                }
            }
        } else {
            ink.push(InkRect {
                x: left,
                y: top,
                w: right - left,
                h: bottom - top,
                highlight: false,
            });
        }
        ink.sort_by_key(|b| (b.x, b.y, b.w, b.h, b.highlight));
        ink.dedup_by_key(|b| (b.x, b.y, b.w, b.h, b.highlight));
        if right - left >= 3 && bottom - top >= 3 {
            gates.push(Gate { start, end, ink });
        }
    }
    gates
}

fn sentence_bounds(plan: &Plan) -> (f64, f64, f64, f64) {
    let cues = plan.detections.iter().flatten().chain(plan.cues.iter());
    let mut bounds = (1_f64, 1_f64, 0_f64, 0_f64);
    for c in cues {
        let boxes = if c.words.is_empty() {
            vec![(c.x, c.y, c.w, c.h)]
        } else {
            c.words.iter().map(|b| (b.x, b.y, b.w, b.h)).collect()
        };
        for (x, y, w, h) in boxes {
            bounds.0 = bounds.0.min(x);
            bounds.1 = bounds.1.min(y);
            bounds.2 = bounds.2.max(x + w);
            bounds.3 = bounds.3.max(y + h);
        }
    }
    bounds
}
fn pixel_placement(
    plan: &Plan,
    width: u32,
    height: u32,
    x: u32,
    y: u32,
    w: u32,
) -> (u32, i64, i64) {
    let bounds = sentence_bounds(plan);
    pixel_placement_bounds(plan, width, height, x, y, w, bounds)
}
fn pixel_placement_bounds(
    plan: &Plan,
    width: u32,
    height: u32,
    x: u32,
    y: u32,
    w: u32,
    bounds: (f64, f64, f64, f64),
) -> (u32, i64, i64) {
    let available = (2. * (plan.x * 1080. - 24.).min(1080. - 24. - plan.x * 1080.)).max(64.);
    let target = if let Some(b) = &plan.destination {
        let sw = (bounds.2 - bounds.0).max(0.02) * width as f64;
        let sh = (bounds.3 - bounds.1).max(0.005) * height as f64;
        ((b.w * 1080. - 8.) / (sw + 16.)).min((b.h * 1920. - 8.) / (sh + 16.)) * sw
    } else {
        (820. * plan.font_size as f64 / 48.)
            .min(plan.max_width.unwrap_or(0.8) * 1080.)
            .min(available)
    };
    let span = (bounds.2 - bounds.0).max(0.02) * width as f64;
    let layer_w = ((target / span * w as f64 / 2.).floor() * 2.).clamp(2., 4096.) as u32;
    let scale = layer_w as f64 / w as f64;
    let (cx, cy, source_y) = if let Some(b) = &plan.destination {
        (
            (b.x + b.w / 2.) * 1080.,
            (b.y + b.h / 2.) * 1920.,
            (bounds.1 + bounds.3) / 2.,
        )
    } else {
        (plan.x * 1080., plan.y * 1920., bounds.3)
    };
    (
        layer_w,
        (cx - ((bounds.0 + bounds.2) / 2. * width as f64 - x as f64) * scale).round() as i64,
        (cy - (source_y * height as f64 - y as f64) * scale).round() as i64,
    )
}
fn pixel_crop(plan: &Plan, width: u32, height: u32) -> (u32, u32, u32, u32) {
    let fallback = Region {
        x: 0.1,
        y: 0.9,
        w: 0.8,
        h: 0.085,
    };
    let r = plan.region.as_ref().unwrap_or(&fallback);
    let bounds = sentence_bounds(plan);
    let left = if plan.source_area_manual {
        r.x
    } else {
        r.x.min(bounds.0 - 0.006_f64.max(8. / width as f64))
    }
    .max(0.001);
    let top = if plan.source_area_manual {
        r.y
    } else {
        r.y.min(bounds.1 - 0.006_f64.max(8. / height as f64))
    }
    .max(0.001);
    let right = if plan.source_area_manual {
        r.x + r.w
    } else {
        (r.x + r.w).max(bounds.2 + 0.006_f64.max(8. / width as f64))
    }
    .min(0.999);
    let bottom = if plan.source_area_manual {
        r.y + r.h
    } else {
        (r.y + r.h).max(bounds.3 + 0.006_f64.max(8. / height as f64))
    }
    .min(0.999);
    let x = ((left * width as f64).floor() as u32).clamp(2, width - 4) / 2 * 2;
    let y = ((top * height as f64).floor() as u32).clamp(2, height - 4) / 2 * 2;
    let w = ((right * width as f64).ceil() as u32 - x + 1).clamp(2, width - x - 2) / 2 * 2;
    let h = ((bottom * height as f64).ceil() as u32 - y + 1).clamp(2, height - y - 2) / 2 * 2;
    (x, y, w, h)
}
fn pixels_graph(base: &str, plan: &Plan, width: u32, height: u32) -> String {
    let (x, y, w, h) = pixel_crop(plan, width, height);
    let gates = pixel_gates(plan, width, height, x, y, w, h);
    if gates.is_empty() {
        return base.into();
    }
    let placement = pixel_placement(plan, width, height, x, y, w);
    let layer_w = placement.0;
    let mut gate =
        "[pixgatesrc]format=gray,lut=y=0,split=2[pixlettergate0][pixhighlightgate0];".to_string();
    for (name, highlight) in [("pixlettergate", false), ("pixhighlightgate", true)] {
        let mut index = 0;
        for g in &gates {
            for b in &g.ink {
                if plan.detections.is_some() && b.highlight != highlight {
                    continue;
                }
                gate.push_str(&format!("[{name}{index}]drawbox=x={}:y={}:w={}:h={}:color=white:t=fill:enable='gte(t,{:.4})*lt(t,{:.4})'[{name}{}];",b.x,b.y,b.w,b.h,g.start,g.end,index+1));
                index += 1;
            }
        }
        gate.push_str(&format!("[{name}{index}]null[{name}];"));
    }
    let mut repair = String::new();
    let mut input = "[pixbase]".to_string();
    if plan.repair {
        repair.push_str(&format!(
            "{input}{}[pixclean];",
            repair_filter(sentence_bounds(plan), width, height, 4.)
        ));
        input = "[pixclean]".into();
    }
    let frame = base.replacen("[0:v:0]", &input, 1);
    let framed = repair + frame.strip_suffix("[out]").unwrap_or(&frame) + "[pixframed];";
    include_str!("../../resources/subtitle-pixels.ffgraph")
        .replace("{{BASE}}", &framed)
        .replace("{{GATE}}", &gate)
        .replace("{{X}}", &x.to_string())
        .replace("{{Y}}", &y.to_string())
        .replace("{{W}}", &w.to_string())
        .replace("{{H}}", &h.to_string())
        .replace("{{LAYER_W}}", &layer_w.to_string())
        .replace("{{DEST_X}}", &placement.1.to_string())
        .replace("{{DEST_Y}}", &placement.2.to_string())
        .trim()
        .to_string()
}

pub fn prepare(base: &str, plan: &Plan, width: u32, height: u32) -> Result<Work, String> {
    let work = Work::new()?;
    fs::write(work.0.join("captions.ass"), ass(plan)).map_err(|e| e.to_string())?;
    fs::write(
        work.0.join("Montserrat-Bold.ttf"),
        include_bytes!("../../resources/Montserrat-Bold.ttf"),
    )
    .map_err(|e| e.to_string())?;
    fs::write(
        work.0.join("filter.ffgraph"),
        graph(base, plan, width, height),
    )
    .map_err(|e| e.to_string())?;
    Ok(work)
}

// Render the foreground at every output frame. Sampled OCR boxes guide letter
// selection but never act as rectangular clipping masks.
pub async fn prepare_render(
    app: &tauri::AppHandle,
    source: &std::path::Path,
    base: &str,
    plan: &Plan,
    width: u32,
    height: u32,
    time: Option<f64>,
) -> Result<Work, String> {
    let work = prepare(base, plan, width, height)?;
    let pixels = plan.method.as_deref() == Some("pixels");
    if !pixels && !plan.repair {
        return Ok(work);
    }
    let (mut x, mut y, mut w, mut h) = pixel_crop(plan, width, height);
    let gates = pixel_gates(plan, width, height, x, y, w, h);
    if gates.is_empty() && pixels {
        fs::write(work.0.join("filter.ffgraph"), base).map_err(|e| e.to_string())?;
        return Ok(work);
    }
    if !plan.source_area_manual {
        x = 2;
        w = width - 4;
    }
    if plan.repair {
        let bottom = (y + h + 16).min(height - 2);
        y = y.saturating_sub(16).max(2);
        h = bottom - y;
    }
    let observations = plan.detections.iter().flatten().chain(plan.cues.iter());
    let mut hints = Vec::new();
    for c in observations {
        if c.words.is_empty() {
            hints.push(caption_matte::Hint {
                start: c.start,
                end: c.end,
                x: c.x * width as f64 - x as f64,
                y: c.y * height as f64 - y as f64,
                w: c.w * width as f64,
                h: c.h * height as f64,
                glyph: false,
                letters: caption_matte::letters(&c.text),
            });
        } else {
            for b in c
                .words
                .iter()
                .filter(|b| !["mark", "highlight", "accent"].contains(&b.text.as_str()))
            {
                hints.push(caption_matte::Hint {
                    start: c.start,
                    end: c.end,
                    x: b.x * width as f64 - x as f64,
                    y: b.y * height as f64 - y as f64,
                    w: b.w * width as f64,
                    h: b.h * height as f64,
                    glyph: b.text == "glyph",
                    letters: caption_matte::letters(&b.text),
                });
            }
        }
    }
    let glyph_h = median(hints.iter().map(|b| b.h).collect());
    let mut args = vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-nostdin".into(),
        "-y".into(),
    ];
    args.extend([
        "-i".into(),
        source.to_string_lossy().into_owned(),
        "-vf".into(),
        format!("fps=30:start_time=0,crop={w}:{h}:{x}:{y}"),
    ]);
    args.extend([
        "-pix_fmt".into(),
        "rgb24".into(),
        "-f".into(),
        "rawvideo".into(),
        "source.rgb".into(),
    ]);
    run_matte_ffmpeg(app, &work, args).await?;
    let input = work.0.join("source.rgb");
    let output = work.0.join("layer.rgba");
    let spec = caption_matte::Spec {
        width: w as usize,
        height: h as usize,
        glyph_h,
        hints,
    };
    let repaired = work.0.join("repair.rgba");
    let repair_enabled = plan.repair;
    let metadata = tauri::async_runtime::spawn_blocking(move || {
        let metadata = caption_matte::process(&input, &output, &spec, 0., 30.)?;
        if repair_enabled {
            subtitle_repair::process(&input, &output, &repaired, &spec, 30.)?;
        }
        Ok::<_, String>(metadata)
    })
    .await
    .map_err(|e| e.to_string())??;
    fs::remove_file(work.0.join("source.rgb")).map_err(|e| e.to_string())?;
    if metadata.spans.is_empty() && pixels {
        fs::remove_file(work.0.join("layer.rgba")).map_err(|e| e.to_string())?;
        fs::write(work.0.join("filter.ffgraph"), base).map_err(|e| e.to_string())?;
        return Ok(work);
    }
    for name in ["layer", "repair"] {
        if (name == "repair" && !plan.repair) || (name == "layer" && !pixels) {
            continue;
        }
        run_matte_ffmpeg(
            app,
            &work,
            vec![
                "-hide_banner".into(),
                "-loglevel".into(),
                "error".into(),
                "-nostdin".into(),
                "-y".into(),
                "-f".into(),
                "rawvideo".into(),
                "-pixel_format".into(),
                "rgba".into(),
                "-video_size".into(),
                format!("{w}x{h}"),
                "-framerate".into(),
                "30".into(),
                "-i".into(),
                format!("{name}.rgba"),
                "-c:v".into(),
                "qtrle".into(),
                format!("{name}.mov"),
            ],
        )
        .await?;
        fs::remove_file(work.0.join(format!("{name}.rgba"))).map_err(|e| e.to_string())?;
    }
    let mut repair = String::new();
    let mut stream = "[0:v:0]".to_string();
    let bounds = (
        (metadata.bounds[0] as f64 + x as f64) / width as f64,
        (metadata.bounds[1] as f64 + y as f64) / height as f64,
        (metadata.bounds[2] as f64 + x as f64) / width as f64,
        (metadata.bounds[3] as f64 + y as f64) / height as f64,
    );
    let movie_time = if let Some(t) = time {
        format!("trim=start={t:.4},setpts=PTS-STARTPTS+{t:.4}/TB,")
    } else {
        String::new()
    };
    // The local repair holds neighboring confirmed masks across detection gaps.
    if plan.repair {
        repair = format!("movie=filename=repair.mov,{movie_time}null[repairlayer];{stream}[repairlayer]overlay=x={x}:y={y}:format=auto:eof_action=pass[clean];");
        stream = "[clean]".into();
    }
    let framed = base.replacen("[0:v:0]", &stream, 1);
    let graph = if pixels {
        let placement = pixel_placement_bounds(plan, width, height, x, y, w, bounds);
        format!("{repair}{}[framed];movie=filename=layer.mov,{movie_time}scale={}:-2[layer];[framed][layer]overlay=x={}:y={}:format=auto:eof_action=pass[out]",
            framed.trim_end_matches("[out]"),placement.0,placement.1,placement.2)
    } else {
        format!(
            "{repair}{}[framed];[framed]subtitles=filename=captions.ass:fontsdir=.[out]",
            framed.trim_end_matches("[out]")
        )
    };
    fs::write(work.0.join("filter.ffgraph"), graph).map_err(|e| e.to_string())?;
    Ok(work)
}
async fn run_matte_ffmpeg(
    app: &tauri::AppHandle,
    work: &Work,
    args: Vec<String>,
) -> Result<(), String> {
    let output = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| e.to_string())?
        .current_dir(&work.0)
        .args(args)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "Subtitle extraction failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    Ok(())
}
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    time: f64,
    image: String,
    width: u32,
    height: u32,
}
#[tauri::command]
pub async fn subtitle_frames(
    app: tauri::AppHandle,
    path: String,
    duration: f64,
) -> Result<Vec<Frame>, String> {
    let source = super::validate_video(&path)?;
    if !duration.is_finite() || duration <= 0. || duration > 600. {
        return Err("Subtitle scanning supports clips up to 10 minutes.".into());
    }
    let work = Work::new()?;
    let target = work.0.join("frame-%06d.png");
    let output = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| e.to_string())?
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-i",
            source.to_str().ok_or("Invalid path")?,
            "-t",
            &duration.to_string(),
            "-vf",
            "fps=8:start_time=0,crop=iw:trunc(ih*0.45/2)*2:0:ih-oh,scale=960:-2",
            "-frames:v",
            "4800",
            "-compression_level",
            "1",
            target.to_str().ok_or("Invalid path")?,
        ])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into());
    }
    let mut files = fs::read_dir(&work.0)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("png"))
        .collect::<Vec<_>>();
    files.sort();
    let mut frames = Vec::new();
    for (i, p) in files.into_iter().enumerate() {
        let bytes = fs::read(p).map_err(|e| e.to_string())?;
        if bytes.len() < 24 {
            return Err("Invalid scan frame".into());
        }
        let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
        let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
        frames.push(Frame {
            time: i as f64 / 8.,
            image: format!("data:image/png;base64,{}", STANDARD.encode(bytes)),
            width,
            height,
        });
    }
    Ok(frames)
}
#[tauri::command]
pub async fn subtitle_preview(
    app: tauri::AppHandle,
    path: String,
    width: u32,
    height: u32,
    duration: f64,
    mode: String,
    color: String,
    plan: Plan,
    time: f64,
) -> Result<String, String> {
    let source = super::validate_video(&path)?;
    validate(&plan, duration, width, height)?;
    if !time.is_finite()
        || time < 0.
        || time > duration
        || !["fill", "blur", "solid"].contains(&mode.as_str())
        || !regex::Regex::new(r"^#[a-fA-F0-9]{6}$")
            .unwrap()
            .is_match(&color)
    {
        return Err("Invalid preview settings".into());
    }
    let settings = super::Settings {
        mode,
        color,
        quality: "standard".into(),
        output_dir: String::new(),
    };
    let base = super::filter(&settings);
    let work = prepare_render(&app, &source, &base, &plan, width, height, Some(time)).await?;
    let graph = fs::read_to_string(work.0.join("filter.ffgraph")).map_err(|e| e.to_string())?;
    let graph = graph
        .replacen(
            "[0:v:0]",
            &format!("[0:v:0]setpts=PTS+{time:.4}/TB[absolute];[absolute]"),
            1,
        )
        .trim_end_matches("[out]")
        .to_string()
        + "[large];[large]scale=540:960[out]";
    fs::write(work.0.join("filter.ffgraph"), graph).map_err(|e| e.to_string())?;
    let target = work.0.join("preview.png");
    let output = app
        .shell()
        .sidecar("ffmpeg")
        .map_err(|e| e.to_string())?
        .current_dir(&work.0)
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-ss",
            &time.to_string(),
            "-i",
            source.to_str().ok_or("Invalid path")?,
            "-filter_complex_script",
            "filter.ffgraph",
            "-map",
            "[out]",
            "-frames:v",
            "1",
            target.to_str().ok_or("Invalid path")?,
        ])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "Preview failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(fs::read(target).map_err(|e| e.to_string())?)
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn wraps_bundled_font_and_fits_long_romanian_sentences() {
        let wrapped = wrap("ĂÎȚÂȘ WWWWWWWWWWWWWWWW cuvinte mici și înghețată", 80, 480.);
        assert!(wrapped.contains("ĂÎȚÂȘ"));
        for line in wrapped.split("\\N") {
            assert!(font_width(line, 80) <= 480.);
        }
    }
    #[test]
    fn rejects_invalid_cue_times_and_escapes_text() {
        let mut p = Plan {
            enabled: true,
            method: Some("text".into()),
            region: None,
            source_area_manual: false,
            destination: None,
            x: 0.45,
            y: 0.65,
            font_size: 48,
            max_width: None,
            repair: true,
            detections: None,
            cues: vec![Cue {
                start: 1.,
                end: 2.,
                text: "{\\pos(0,0)}Test".into(),
                confidence: 100.,
                words: Vec::new(),
                x: 0.2,
                y: 0.9,
                w: 0.5,
                h: 0.05,
            }],
        };
        assert!(validate(&p, 3., 720, 900).is_ok());
        assert!(!ass(&p).contains("{\\pos(0,0)}"));
        p.method = Some("pixels".into());
        p.region = Some(Region {
            x: 0.3,
            y: 0.65,
            w: 0.4,
            h: 0.03,
        });
        p.source_area_manual = true;
        assert_eq!(graph("[0:v:0]null[out]", &p, 720, 900), "[0:v:0]null[out]");
        p.source_area_manual = false;
        assert_ne!(graph("[0:v:0]null[out]", &p, 720, 900), "[0:v:0]null[out]");
        p.destination = Some(Region {
            x: 0.16,
            y: 0.2,
            w: 0.6,
            h: 0.12,
        });
        let first = pixel_placement(&p, 720, 900, 72, 800, 576);
        p.destination.as_mut().unwrap().y = 0.38;
        let shifted = pixel_placement(&p, 720, 900, 72, 800, 576);
        assert_eq!(shifted.1, first.1);
        assert!((shifted.2 - first.2 - 346).abs() <= 1);
        p.destination.as_mut().unwrap().h = 0.03;
        assert!(pixel_placement(&p, 720, 900, 72, 800, 576).0 < first.0);
        p.destination = None;
        p.detections = Some(Vec::new());
        assert_eq!(graph("[0:v:0]null[out]", &p, 720, 900), "[0:v:0]null[out]");
        p.cues[0].end = 0.;
        assert!(validate(&p, 3., 720, 900).is_err());
    }
}
