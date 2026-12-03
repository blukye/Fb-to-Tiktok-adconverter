//! Frame-local foreground extraction. No source background is copied into the
//! outline, and complete connected letters are retained rather than clipped to
//! sampled OCR rectangles. This module is also compiled by the standalone script.
use std::{
    collections::VecDeque,
    fs::File,
    io::{BufRead, BufReader, BufWriter, Read, Write},
    path::Path,
};

#[derive(Clone)]
pub struct Hint {
    pub start: f64,
    pub end: f64,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub glyph: bool,
    pub letters: Vec<char>,
}
pub struct Spec {
    pub width: usize,
    pub height: usize,
    pub glyph_h: f64,
    pub hints: Vec<Hint>,
}
pub struct Metadata {
    pub bounds: [usize; 4],
    pub spans: Vec<(f64, f64)>,
}
pub fn letters(text: &str) -> Vec<char> {
    if [
        "word",
        "glyph",
        "mark",
        "highlight",
        "accent",
        "Confirmed subtitle pixels",
    ]
    .contains(&text)
    {
        return Vec::new();
    }
    text.chars()
        .filter(|c| c.is_alphabetic())
        .map(|c| match c {
            'ă' | 'Ă' | 'â' | 'Â' => 'A',
            'î' | 'Î' => 'I',
            'ș' | 'Ș' | 'ş' | 'Ş' => 'S',
            'ț' | 'Ț' | 'ţ' | 'Ţ' => 'T',
            _ => c.to_ascii_uppercase(),
        })
        .collect()
}
struct Part {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
    points: Vec<usize>,
    outline: f64,
}
fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(f64::total_cmp);
    v.get(v.len() / 2).copied().unwrap_or(1.)
}
fn bright(r: u8, g: u8, b: u8) -> bool {
    r.min(g).min(b) > 145
        || (g > 135 && b > 135 && (r as f64) < g.min(b) as f64 * 0.82)
        || (r > 160 && g > 145 && (b as f64) < r.min(g) as f64 * 0.72)
        || (r > 160 && (g as f64) < r as f64 * 0.55 && (b as f64) < r as f64 * 0.55)
        || (g > 135 && (r as f64) < g as f64 * 0.6 && (b as f64) < g as f64 * 0.65)
        || (r > 210 && b > 150 && (g as f64) < r as f64 * 0.62 && r as f64 >= b as f64 * 0.92)
        || (b > 175 && r < 110 && g < 140)
}
fn dark(rgb: &[u8], i: usize) -> bool {
    let p = &rgb[i * 3..i * 3 + 3];
    0.213 * p[0] as f64 + 0.715 * p[1] as f64 + 0.072 * (p[2] as f64) < 110.
}
fn adjacent(i: usize, w: usize, h: usize) -> impl Iterator<Item = usize> {
    let x = i % w;
    let y = i / w;
    (-1isize..=1).flat_map(move |dy| {
        (-1isize..=1).filter_map(move |dx| {
            let xx = x as isize + dx;
            let yy = y as isize + dy;
            ((dx != 0 || dy != 0) && xx >= 0 && yy >= 0 && xx < w as isize && yy < h as isize)
                .then_some((yy.max(0) as usize) * w + xx.max(0) as usize)
        })
    })
}
fn parts(mask: &mut [u8], w: usize, h: usize, rgb: &[u8]) -> Vec<Part> {
    let mut result = Vec::new();
    for seed in 0..mask.len() {
        if mask[seed] != 1 {
            continue;
        }
        let mut points = vec![seed];
        mask[seed] = 2;
        let mut pos = 0;
        let (mut x0, mut x1, mut y0, mut y1) = (seed % w, seed % w, seed / w, seed / w);
        let (mut boundary, mut outlined) = (0, 0);
        while pos < points.len() {
            let i = points[pos];
            pos += 1;
            let x = i % w;
            let y = i / w;
            x0 = x0.min(x);
            x1 = x1.max(x);
            y0 = y0.min(y);
            y1 = y1.max(y);
            let mut edge = false;
            for n in adjacent(i, w, h) {
                if mask[n] == 0 {
                    edge = true
                }
                if mask[n] == 1 {
                    mask[n] = 2;
                    points.push(n)
                }
            }
            if edge {
                boundary += 1;
                if adjacent(i, w, h)
                    .any(|n| dark(rgb, n) || adjacent(n, w, h).any(|nn| dark(rgb, nn)))
                {
                    outlined += 1
                }
            }
        }
        result.push(Part {
            x: x0,
            y: y0,
            w: x1 - x0 + 1,
            h: y1 - y0 + 1,
            points,
            outline: outlined as f64 / (boundary.max(1) as f64),
        });
    }
    result
}
fn palette(p: &Part, rgb: &[u8]) -> [u8; 3] {
    let mut points = p.points.clone();
    points.sort_unstable_by_key(|i| rgb[i * 3].max(rgb[i * 3 + 1]).max(rgb[i * 3 + 2]));
    let points = &points[points.len() / 2..];
    let mut color = [0; 3];
    for c in 0..3 {
        color[c] = median(points.iter().map(|i| rgb[i * 3 + c] as f64).collect()).round() as u8;
    }
    color
}
fn stable_mark(p: &Part, reference: &[u8], w: usize, h: usize) -> bool {
    let overlap = p
        .points
        .iter()
        .filter(|&&i| bright(reference[i * 3], reference[i * 3 + 1], reference[i * 3 + 2]))
        .count();
    let mut count = 0;
    let mut cx = 0.;
    let mut cy = 0.;
    for y in p.y.saturating_sub(1)..(p.y + p.h + 1).min(h) {
        for x in p.x.saturating_sub(1)..(p.x + p.w + 1).min(w) {
            let i = y * w + x;
            if bright(reference[i * 3], reference[i * 3 + 1], reference[i * 3 + 2]) {
                count += 1;
                cx += x as f64;
                cy += y as f64;
            }
        }
    }
    let own_x = p.points.iter().map(|i| (i % w) as f64).sum::<f64>() / p.points.len() as f64;
    let own_y = p.points.iter().map(|i| (i / w) as f64).sum::<f64>() / p.points.len() as f64;
    count > 0
        && overlap as f64 / (p.points.len() + count - overlap) as f64 > 0.68
        && (cx / count as f64 - own_x).abs() < 0.8
        && (cy / count as f64 - own_y).abs() < 0.8
}
fn frame(rgb: &[u8], spec: &Spec, time: f64, references: &[&[u8]]) -> Vec<u8> {
    let gh = spec.glyph_h.max(4.);
    let mut hints = spec
        .hints
        .iter()
        .filter(|b| {
            time >= b.start - 0.09 && time < b.end + 0.09 && b.h >= gh * 0.4 && b.h <= gh * 1.9
        })
        .cloned()
        .collect::<Vec<_>>();
    hints.sort_by(|a, b| (a.y + a.h).total_cmp(&(b.y + b.h)));
    let mut rows: Vec<Vec<Hint>> = Vec::new();
    for hint in hints {
        if let Some(row) = rows.last_mut().filter(|row| {
            hint.y + hint.h - median(row.iter().map(|b| b.y + b.h).collect()) < gh * 0.65
        }) {
            row.push(hint);
        } else {
            rows.push(vec![hint]);
        }
    }
    if rows.len() <= 1 {
        return frame_row(rgb, spec, time, references);
    }
    let mut out = vec![0; spec.width * spec.height * 4];
    for hints in rows {
        let row_spec = Spec {
            width: spec.width,
            height: spec.height,
            glyph_h: gh,
            hints,
        };
        let row = frame_row(rgb, &row_spec, time, references);
        for (dst, src) in out.chunks_exact_mut(4).zip(row.chunks_exact(4)) {
            if src[3] > dst[3] {
                dst.copy_from_slice(src);
            }
        }
    }
    out
}
fn frame_row(rgb: &[u8], spec: &Spec, time: f64, references: &[&[u8]]) -> Vec<u8> {
    let (w, h) = (spec.width, spec.height);
    let mut out = vec![0; w * h * 4];
    let active = spec
        .hints
        .iter()
        .filter(|b| time >= b.start - 0.09 && time < b.end + 0.09)
        .collect::<Vec<_>>();
    if active.is_empty() {
        return out;
    }
    let gh = spec.glyph_h.max(4.);
    let expected = median(active.iter().map(|b| b.y + b.h).collect());
    let left = active.iter().map(|b| b.x).fold(f64::INFINITY, f64::min) - gh * 0.7;
    let right = active.iter().map(|b| b.x + b.w).fold(0., f64::max) + gh * 0.7;
    let mut mask = (0..w * h)
        .map(|i| u8::from(bright(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])))
        .collect::<Vec<_>>();
    let components = parts(&mut mask, w, h, rgb);
    let candidates = components
        .iter()
        .filter(|p| {
            let cx = (p.x as f64) + (p.w as f64) / 2.;
            p.h as f64 >= gh * 0.2
                && p.h as f64 <= gh * 1.9
                && p.w as f64 <= gh * 3.2
                && p.points.len() >= 3
                && cx >= left
                && cx <= right
                && p.outline >= 0.35
                && ((p.y + p.h) as f64 - expected).abs() < gh * 0.85
        })
        .collect::<Vec<_>>();
    let anchors = candidates
        .iter()
        .filter(|p| p.h as f64 >= gh * 0.45)
        .collect::<Vec<_>>();
    let nearest = active.iter().filter(|b| b.glyph).min_by(|a, b| {
        (((a.start + a.end) / 2. - time).abs()).total_cmp(&((b.start + b.end) / 2. - time).abs())
    });
    let expected_glyphs = nearest
        .map(|n| {
            active
                .iter()
                .filter(|b| b.glyph && (b.start - n.start).abs() < 0.001)
                .count()
        })
        .unwrap_or(0);
    if anchors.len() < 2 {
        return out;
    }
    let baseline = median(anchors.iter().map(|p| (p.y + p.h) as f64).collect());
    let body_h = median(anchors.iter().map(|p| p.h as f64).collect());
    let mut bodies = candidates
        .into_iter()
        .filter(|p| {
            // Short colored reflections can share the row's baseline. They
            // are not letter bodies; detached accents are handled below.
            p.h as f64 >= body_h * 0.45
                && (p.y + p.h) as f64 >= baseline - body_h * 0.3
                && (p.y + p.h) as f64 <= baseline + body_h * 0.2
        })
        .collect::<Vec<_>>();
    // Follow the current row through complete neighboring words. OCR samples
    // may lag a highlight transition and omit the first/last word; never use
    // those temporary rectangles as hard horizontal cutoffs.
    loop {
        let before = bodies.len();
        for p in &components {
            if bodies.iter().any(|b| std::ptr::eq(*b, p))
                || p.outline < 0.6
                || (p.h as f64) < body_h * 0.4
                || (p.h as f64) > body_h * 1.6
                || (p.w as f64) > body_h * 3.2
                || ((p.y + p.h) as f64) < baseline - body_h * 0.3
                || ((p.y + p.h) as f64) > baseline + body_h * 0.2
            {
                continue;
            }
            if bodies.iter().any(|b| {
                let gap =
                    (p.x as isize - (b.x + b.w) as isize).max(b.x as isize - (p.x + p.w) as isize);
                gap >= 0 && (gap as f64) < body_h * 0.85
            }) {
                bodies.push(p)
            }
        }
        if bodies.len() == before {
            break;
        }
    }
    if bodies.len() < 2 || (bodies.len() as f64) < expected_glyphs as f64 * 0.55 {
        return out;
    }
    let mut selected = bodies.clone();
    let allows_mark = |body: &Part, above: bool| {
        // Only use OCR to reject an impossible accent when a complete word has
        // a one-to-one match with the observed letter bodies. Ambiguous OCR is
        // never used to clip or remove a real mark.
        let word = active
            .iter()
            .filter(|b| {
                !b.letters.is_empty()
                    && (body.x as f64 + body.w as f64 / 2.) >= b.x - 2.
                    && (body.x as f64 + body.w as f64 / 2.) <= b.x + b.w + 2.
            })
            .min_by(|a, b| {
                (((a.start + a.end) / 2. - time).abs())
                    .total_cmp(&((b.start + b.end) / 2. - time).abs())
            });
        if let Some(word) = word {
            let mut observed = bodies
                .iter()
                .filter(|b| {
                    b.x as f64 + b.w as f64 / 2. >= word.x - 2.
                        && b.x as f64 + b.w as f64 / 2. <= word.x + word.w + 2.
                })
                .collect::<Vec<_>>();
            observed.sort_by_key(|b| b.x);
            if observed.len() == word.letters.len() {
                if let Some(index) = observed.iter().position(|b| std::ptr::eq(**b, body)) {
                    return if above {
                        ['A', 'I'].contains(&word.letters[index])
                    } else {
                        ['S', 'T'].contains(&word.letters[index])
                    };
                }
            }
        }
        true
    };
    for p in &components {
        if bodies.iter().any(|b| std::ptr::eq(*b, p)) || p.points.len() < 2 || p.outline < 0.25 {
            continue;
        }
        if bodies.iter().any(|b| {
            let cx = p.x as f64 + p.w as f64 / 2.;
            let above = b.y as f64 - (p.y + p.h) as f64;
            let below = p.y as f64 - (b.y + b.h) as f64;
            cx >= b.x as f64 - 1.
                && cx <= (b.x + b.w) as f64 + 1.
                && p.w as f64 <= (b.w as f64 * 1.5).max(body_h * 0.85)
                && p.h as f64 <= body_h * 0.55
                && ((above >= -1.
                    && above <= body_h * 0.55
                    && p.h as f64 >= body_h * 0.1
                    && p.w <= p.h * 4
                    && allows_mark(b, true))
                    || (below >= -1.
                        && below <= body_h * 0.35
                        && p.w as f64 <= body_h * 0.28
                        && p.h as f64 >= body_h * 0.12
                        && p.h as f64 >= p.w as f64 * 0.6
                        && allows_mark(b, false)))
        }) && references
            .iter()
            .any(|reference| stable_mark(p, reference, w, h))
        {
            selected.push(p)
        }
    }
    // Keep colored highlight shapes independently from the letter outline.
    let mut purple = (0..w * h)
        .map(|i| {
            let (r, g, b) = (rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
            u8::from(
                r >= 70
                    && b >= 85
                    && g < 90
                    && (r as f64) > g as f64 * 1.3
                    && (b as f64) > g as f64 * 1.3,
            )
        })
        .collect::<Vec<_>>();
    for p in parts(&mut purple, w, h, rgb) {
        if p.w as f64 >= body_h * 0.5
            && p.h as f64 >= body_h * 0.5
            && p.h as f64 <= body_h * 3.
            && p.points.len() as f64 / (p.w * p.h) as f64 > 0.25
            && bodies
                .iter()
                .any(|b| p.x < b.x + b.w && p.x + p.w > b.x && p.y < b.y + b.h && p.y + p.h > b.y)
        {
            let color = palette(&p, rgb);
            for i in p.points {
                out[i * 4..i * 4 + 3].copy_from_slice(&color);
                out[i * 4 + 3] = 255;
            }
        }
    }
    let mut ink = vec![0u8; w * h];
    let mut colors = vec![[0u8; 3]; w * h];
    for p in selected {
        let color = palette(p, rgb);
        for &i in &p.points {
            ink[i] = 255;
            colors[i] = color;
            // Recover compressed/antialiased edge pixels beside confirmed ink.
            for n in adjacent(i, w, h) {
                if ink[n] == 255 {
                    continue;
                }
                let similarity = (0..3)
                    .map(|c| rgb[n * 3 + c] as f64 * color[c] as f64)
                    .sum::<f64>()
                    / (0..3)
                        .map(|c| (color[c] as f64).powi(2))
                        .sum::<f64>()
                        .max(1.);
                let a = ((similarity - 0.12) / 0.88 * 255.).clamp(0., 255.) as u8;
                if a > ink[n] {
                    ink[n] = a;
                    colors[n] = color;
                }
            }
        }
    }
    // A clean outline follows the actual glyph silhouette. Background pixels
    // can never become little blocks or wedges around this outline.
    let radius = (body_h * 0.12).clamp(1.5, 6.);
    let reach = (radius + 0.5).ceil() as isize;
    for i in 0..ink.len() {
        if ink[i] < 128 {
            continue;
        }
        let (x, y) = ((i % w) as isize, (i / w) as isize);
        for dy in -reach..=reach {
            for dx in -reach..=reach {
                let (xx, yy) = (x + dx, y + dy);
                if xx < 0 || yy < 0 || xx >= w as isize || yy >= h as isize {
                    continue;
                }
                let alpha = ((radius + 0.5 - ((dx * dx + dy * dy) as f64).sqrt()) * 255.)
                    .clamp(0., 255.) as u8;
                let j = yy as usize * w + xx as usize;
                if alpha > out[j * 4 + 3] {
                    out[j * 4..j * 4 + 3].fill(0);
                    out[j * 4 + 3] = alpha;
                }
            }
        }
    }
    for i in 0..ink.len() {
        if ink[i] == 0 {
            continue;
        }
        // The outline beneath the fill is opaque, so edge coverage is expressed
        // as a blend with black, not by exposing the original video background.
        for c in 0..3 {
            out[i * 4 + c] = (colors[i][c] as u16 * ink[i] as u16 / 255) as u8;
        }
        out[i * 4 + 3] = 255;
    }
    out
}
#[allow(dead_code)] // Used by the standalone adapter, not by the desktop app.
pub fn read_spec(path: &Path) -> Result<Spec, String> {
    let lines = BufReader::new(File::open(path).map_err(|e| e.to_string())?)
        .lines()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let values = |s: &str| {
        s.split_whitespace()
            .map(str::parse::<f64>)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    };
    let head = values(lines.first().ok_or("Missing matte dimensions")?)?;
    if head.len() != 3 || head[0] < 2. || head[1] < 2. {
        return Err("Invalid matte dimensions".into());
    }
    let mut hints = Vec::new();
    for line in lines.iter().skip(1) {
        let mut fields = line.split_whitespace();
        let b = fields
            .by_ref()
            .take(7)
            .map(str::parse::<f64>)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        if b.len() != 7 {
            return Err("Invalid matte hint".into());
        }
        hints.push(Hint {
            start: b[0],
            end: b[1],
            x: b[2],
            y: b[3],
            w: b[4],
            h: b[5],
            glyph: b[6] > 0.,
            letters: letters(fields.next().unwrap_or("")),
        });
    }
    Ok(Spec {
        width: head[0] as usize,
        height: head[1] as usize,
        glyph_h: head[2],
        hints,
    })
}
pub fn process(
    input: &Path,
    output: &Path,
    spec: &Spec,
    start: f64,
    fps: f64,
) -> Result<Metadata, String> {
    let mut reader = BufReader::new(File::open(input).map_err(|e| e.to_string())?);
    let mut writer = BufWriter::new(File::create(output).map_err(|e| e.to_string())?);
    let size = spec.width * spec.height * 3;
    let mut frames = VecDeque::<Vec<u8>>::new();
    let mut first = 0usize;
    let mut index = 0usize;
    let mut eof = false;
    let mut bounds = [spec.width, spec.height, 0, 0];
    let mut spans: Vec<(f64, f64)> = Vec::new();
    loop {
        while !eof && first + frames.len() <= index + 4 {
            let mut rgb = vec![0; size];
            let mut read = 0;
            while read < size {
                let n = reader.read(&mut rgb[read..]).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                read += n;
            }
            if read == 0 {
                eof = true;
                break;
            }
            if read != size {
                return Err("Incomplete subtitle frame".into());
            }
            frames.push_back(rgb);
        }
        let current = index - first;
        if current >= frames.len() {
            break;
        }
        let mut references = Vec::new();
        if current >= 4 {
            references.push(frames[current - 4].as_slice());
        }
        if current + 4 < frames.len() {
            references.push(frames[current + 4].as_slice());
        }
        let time = start + index as f64 / fps;
        let rgba = frame(&frames[current], spec, time, &references);
        let mut present = false;
        for i in 0..size / 3 {
            if rgba[i * 4 + 3] > 16 {
                present = true;
                bounds[0] = bounds[0].min(i % spec.width);
                bounds[1] = bounds[1].min(i / spec.width);
                bounds[2] = bounds[2].max(i % spec.width + 1);
                bounds[3] = bounds[3].max(i / spec.width + 1);
            }
        }
        if present {
            if let Some(last) = spans
                .last_mut()
                .filter(|last| (last.1 - time).abs() < 0.001)
            {
                last.1 = time + 1. / fps
            } else {
                spans.push((time, time + 1. / fps))
            }
        }
        writer.write_all(&rgba).map_err(|e| e.to_string())?;
        index += 1;
        while index - first > 4 {
            frames.pop_front();
            first += 1;
        }
    }
    writer.flush().map_err(|e| e.to_string())?;
    if spans.is_empty() {
        bounds = [0, 0, 0, 0]
    }
    Ok(Metadata { bounds, spans })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_short_colored_reflections_beside_real_letter_bodies() {
        for (reflection_h, color) in [(7, [210, 105, 70]), (24, [205, 145, 100])] {
            let (w, h) = (120, 50);
            let mut rgb = vec![80; w * h * 3];
            let mut rectangle =
                |x: usize, y: usize, width: usize, height: usize, color: [u8; 3]| {
                    for yy in y..y + height {
                        for xx in x..x + width {
                            rgb[(yy * w + xx) * 3..(yy * w + xx) * 3 + 3].copy_from_slice(&color);
                        }
                    }
                };
            for x in [40, 58, 76] {
                rectangle(x - 2, 10, 14, 28, [0; 3]);
                rectangle(x, 12, 10, 24, [255; 3]);
            }
            // A warm reflection, outlined by a dark object, sharing the baseline.
            let y = 36 - reflection_h;
            rectangle(20, y - 2, 12, reflection_h + 4, [0; 3]);
            rectangle(22, y, 8, reflection_h, color);
            let spec = Spec {
                width: w,
                height: h,
                glyph_h: 24.,
                hints: vec![Hint {
                    start: 0.,
                    end: 1.,
                    x: 40.,
                    y: 12.,
                    w: 46.,
                    h: 24.,
                    glyph: false,
                    letters: letters("ABC"),
                }],
            };
            let matte = frame(&rgb, &spec, 0.5, &[&rgb]);
            assert!((y - 2..38).all(|y| (20..32).all(|x| matte[(y * w + x) * 4 + 3] == 0)));
            assert!((12..36).all(|y| matte[(y * w + 44) * 4 + 3] == 255));
        }
    }
}
