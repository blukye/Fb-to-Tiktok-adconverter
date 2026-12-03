//! Local source-text inpainting. Only the subtitle silhouette and a small soft
//! margin are replaced; the rest of the original frame remains untouched.
use super::caption_matte::Spec;

// Keep reconstructed texture subdued inside the subtitle mask.
const DETAIL_STRENGTH: f32 = 0.5;
const TEXT_MARGIN: f64 = 0.15;
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{BufReader, Read, Seek, SeekFrom, Write},
    path::Path,
};

fn distance(seed: &[bool], w: usize, h: usize) -> Vec<u32> {
    let mut d: Vec<u32> = seed
        .iter()
        .map(|&v| if v { 0 } else { 1_000_000 })
        .collect();
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if x > 0 {
                d[i] = d[i].min(d[i - 1] + 10)
            }
            if y > 0 {
                d[i] = d[i].min(d[i - w] + 10);
                if x > 0 {
                    d[i] = d[i].min(d[i - w - 1] + 14)
                }
                if x + 1 < w {
                    d[i] = d[i].min(d[i - w + 1] + 14)
                }
            }
        }
    }
    for y in (0..h).rev() {
        for x in (0..w).rev() {
            let i = y * w + x;
            if x + 1 < w {
                d[i] = d[i].min(d[i + 1] + 10)
            }
            if y + 1 < h {
                d[i] = d[i].min(d[i + w] + 10);
                if x > 0 {
                    d[i] = d[i].min(d[i + w - 1] + 14)
                }
                if x + 1 < w {
                    d[i] = d[i].min(d[i + w + 1] + 14)
                }
            }
        }
    }
    d
}

// A multiscale harmonic fill joins clean boundary colors smoothly. Solving
// coarse levels first avoids directional streaks and hard meeting lines.
fn harmonic(rgb: &[u8], known: &[bool], w: usize, h: usize) -> Vec<u8> {
    fn solve(original: Vec<[f32; 3]>, known: Vec<bool>, w: usize, h: usize) -> Vec<[f32; 3]> {
        let mut colors = original.clone();
        if w > 8 && h > 8 {
            let (cw, ch) = (w.div_ceil(2), h.div_ceil(2));
            let mut small = vec![[0.; 3]; cw * ch];
            let mut fixed = vec![true; cw * ch];
            for yy in 0..ch {
                for xx in 0..cw {
                    let mut n = 0.;
                    for y in yy * 2..(yy * 2 + 2).min(h) {
                        for x in xx * 2..(xx * 2 + 2).min(w) {
                            fixed[yy * cw + xx] &= known[y * w + x];
                            n += 1.;
                            for c in 0..3 {
                                small[yy * cw + xx][c] += original[y * w + x][c];
                            }
                        }
                    }
                    for c in 0..3 {
                        small[yy * cw + xx][c] /= n;
                    }
                }
            }
            let coarse = solve(small, fixed, cw, ch);
            for y in 0..h {
                for x in 0..w {
                    if !known[y * w + x] {
                        let fx = (x as f32 / 2. - 0.25).max(0.);
                        let fy = (y as f32 / 2. - 0.25).max(0.);
                        let (xx, yy) = (fx.floor() as usize, fy.floor() as usize);
                        let (tx, ty) = (fx - xx as f32, fy - yy as f32);
                        for c in 0..3 {
                            colors[y * w + x][c] = coarse[yy * cw + xx][c] * (1. - tx) * (1. - ty)
                                + coarse[yy * cw + (xx + 1).min(cw - 1)][c] * tx * (1. - ty)
                                + coarse[(yy + 1).min(ch - 1) * cw + xx][c] * (1. - tx) * ty
                                + coarse[(yy + 1).min(ch - 1) * cw + (xx + 1).min(cw - 1)][c]
                                    * tx
                                    * ty;
                        }
                    }
                }
            }
        } else {
            let mut average = [0.; 3];
            let mut count = 0.;
            for (p, &fixed) in original.iter().zip(&known) {
                if fixed {
                    count += 1.;
                    for c in 0..3 {
                        average[c] += p[c];
                    }
                }
            }
            if count > 0. {
                for c in 0..3 {
                    average[c] /= count;
                }
            }
            for (p, &fixed) in colors.iter_mut().zip(&known) {
                if !fixed {
                    *p = average;
                }
            }
        }
        let unknown: Vec<usize> = (0..w * h).filter(|&i| !known[i]).collect();
        for _ in 0..80 {
            for parity in 0..2 {
                for &p in &unknown {
                    let (x, y) = (p % w, p / w);
                    if (x + y) % 2 != parity {
                        continue;
                    }
                    let neighbors = [
                        y * w + x.saturating_sub(1),
                        y * w + (x + 1).min(w - 1),
                        y.saturating_sub(1) * w + x,
                        (y + 1).min(h - 1) * w + x,
                    ];
                    for c in 0..3 {
                        let target = neighbors.iter().map(|&q| colors[q][c]).sum::<f32>() * 0.25;
                        colors[p][c] =
                            (colors[p][c] + 1.5 * (target - colors[p][c])).clamp(0., 255.);
                    }
                }
            }
        }
        colors
    }
    let colors = solve(
        rgb.chunks_exact(3)
            .map(|p| [p[0] as f32, p[1] as f32, p[2] as f32])
            .collect(),
        known.to_vec(),
        w,
        h,
    );
    colors
        .into_iter()
        .flat_map(|p| p.map(|v| v.round() as u8))
        .collect()
}

// If a vertical edge enters and leaves a masked caption at the same column,
// carry it through the fill. Compare clean horizontal profiles on both sides
// so unrelated colors on a moving product do not create vertical streaks.
fn continue_vertical_edges(rgb: &[u8], known: &[bool], colors: &mut [u8], w: usize, h: usize) {
    for x in 3..w.saturating_sub(3) {
        let mut y = 0;
        while y < h {
            if known[y * w + x] {
                y += 1;
                continue;
            }
            let start = y;
            while y < h && !known[y * w + x] {
                y += 1;
            }
            if start < 3 || y + 2 >= h {
                continue;
            }
            let upper = start - 3;
            let lower = y + 2;
            let mut mismatch = 0usize;
            let mut contrast = 0usize;
            let mut count = 0usize;
            for xx in x - 3..=x + 3 {
                if !known[upper * w + xx] || !known[lower * w + xx] {
                    continue;
                }
                for c in 0..3 {
                    let top = rgb[(upper * w + xx) * 3 + c];
                    let bottom = rgb[(lower * w + xx) * 3 + c];
                    mismatch += top.abs_diff(bottom) as usize;
                    contrast += top.abs_diff(rgb[(upper * w + x) * 3 + c]) as usize;
                }
                count += 3;
            }
            if count < 15 {
                continue;
            }
            let weight = (1. - mismatch as f32 / (count as f32 * 18.)).clamp(0., 1.)
                * (contrast as f32 / (count as f32 * 16.)).min(1.)
                * DETAIL_STRENGTH;
            for row in start..y {
                let fraction = (row - upper) as f32 / (lower - upper) as f32;
                for c in 0..3 {
                    let top = rgb[(upper * w + x) * 3 + c] as f32;
                    let bottom = rgb[(lower * w + x) * 3 + c] as f32;
                    let idx = (row * w + x) * 3 + c;
                    let aligned = top + (bottom - top) * fraction;
                    colors[idx] = (colors[idx] as f32 + (aligned - colors[idx] as f32) * weight)
                        .round() as u8;
                }
            }
        }
    }
}

// Grow small, overlapping patches inward from the clean boundary. The
// harmonic estimate guides color while real patches supply edges and grain.
fn restore_spatial_texture(rgb: &[u8], known: &[bool], filled: &mut [u8], w: usize, h: usize) {
    const R: isize = 5;
    let depth = distance(known, w, h);

    let mut donors = vec![false; w * h];
    let safe = distance(&known.iter().map(|&v| !v).collect::<Vec<_>>(), w, h);
    for y in R as usize..h.saturating_sub(R as usize) {
        for x in R as usize..w.saturating_sub(R as usize) {
            donors[y * w + x] = safe[y * w + x] >= 80;
        }
    }
    let mut centers = Vec::new();
    for y in (R as usize..h.saturating_sub(R as usize)).step_by(5) {
        for x in (R as usize..w.saturating_sub(R as usize)).step_by(5) {
            let p = y * w + x;
            if depth[p] > 0 || safe[p] < 50 {
                centers.push(p);
            }
        }
    }
    centers.sort_by_key(|&p| depth[p]);
    let guide = filled.to_vec();
    let mut accumulated = vec![[0f32; 4]; w * h];
    for p in centers {
        let x = p % w;
        let y = p / w;
        let mut offsets = Vec::with_capacity(36);
        for dy in (-R..=R).step_by(2) {
            for dx in (-R..=R).step_by(2) {
                let delta = dy * w as isize + dx;
                let q = p.wrapping_add_signed(delta);
                let weight = if known[q] {
                    1.0
                } else if accumulated[q][3] > 0.3 {
                    0.6
                } else {
                    0.15
                };
                offsets.push((delta, weight));
            }
        }
        let mut lowest = f32::INFINITY;
        let mut source = None;
        for yy in (y.saturating_sub(42)..(y + 43).min(h)).step_by(3) {
            for xx in (x.saturating_sub(36)..(x + 37).min(w)).step_by(3) {
                let d = yy * w + xx;
                if !donors[d] {
                    continue;
                }
                let mut cost = (xx.abs_diff(x) + yy.abs_diff(y)) as f32 * 2.;
                for &(delta, weight) in &offsets {
                    let i = p.wrapping_add_signed(delta);
                    let j = d.wrapping_add_signed(delta);
                    for c in 0..3 {
                        cost += weight * filled[3 * i + c].abs_diff(rgb[3 * j + c]) as f32;
                    }
                    if cost >= lowest {
                        break;
                    }
                }
                if cost < lowest {
                    lowest = cost;
                    source = Some(d);
                }
            }
        }
        let Some(d) = source else { continue };
        let weight_sum: f32 = offsets.iter().map(|o| o.1).sum();
        let quality = (1. - lowest / (3. * weight_sum * 45.)).clamp(0., 1.);
        // Flat or smoothly shaded surfaces need no invented detail. Measure
        // curvature within the donor and soften contributions from weak matches.
        let mut detail = 0f32;
        for dy in -3..=3 {
            for dx in -3..=3 {
                let j = d.wrapping_add_signed(dy * w as isize + dx);
                for c in 0..3 {
                    let v = rgb[j * 3 + c] as f32;
                    let horizontal =
                        2. * v - rgb[(j - 1) * 3 + c] as f32 - rgb[(j + 1) * 3 + c] as f32;
                    let vertical =
                        2. * v - rgb[(j - w) * 3 + c] as f32 - rgb[(j + w) * 3 + c] as f32;
                    detail += horizontal.abs() + vertical.abs();
                }
            }
        }
        let texture = (detail / (49. * 3. * 12.)).min(1.);
        for dy in -R..=R {
            for dx in -R..=R {
                let delta = dy * w as isize + dx;
                let q = p.wrapping_add_signed(delta);
                if known[q] {
                    continue;
                }
                let j = d.wrapping_add_signed(delta);
                let weight = quality * texture * ((6 - dx.abs()) * (6 - dy.abs())) as f32 / 36.;
                for c in 0..3 {
                    accumulated[q][c] += weight * rgb[j * 3 + c] as f32;
                }
                accumulated[q][3] += weight;
                let blend = accumulated[q][3].min(1.) * 0.58 * DETAIL_STRENGTH;
                for c in 0..3 {
                    let predicted = guide[q * 3 + c] as f32;
                    let sample = accumulated[q][c] / accumulated[q][3].max(0.001);
                    filled[q * 3 + c] =
                        (predicted + (sample - predicted).clamp(-56., 56.) * blend).round() as u8;
                }
            }
        }
    }
}

#[cfg(test)]
pub fn inpaint(rgb: &[u8], seed: &[bool], w: usize, h: usize) -> Vec<u8> {
    let rows: Vec<usize> = seed
        .iter()
        .enumerate()
        .filter_map(|(i, &set)| set.then_some(i / w))
        .collect();
    let height = rows
        .iter()
        .max()
        .zip(rows.iter().min())
        .map(|(bottom, top)| bottom - top + 1)
        .unwrap_or(1);
    inpaint_text(rgb, seed, w, h, height as f64, None)
}

fn inpaint_text(
    rgb: &[u8],
    seed: &[bool],
    w: usize,
    h: usize,
    text_height: f64,
    reference: Option<&mut Vec<u8>>,
) -> Vec<u8> {
    let mut rgba = vec![0; w * h * 4];
    if !seed.iter().any(|&v| v) {
        return rgba;
    }
    // The mask follows each letter/highlight, expanded by 15% of letter
    // height on every side. The margin fades into the source frame,
    // and gaps between words remain transparent.
    // Include the original dark stroke in the text footprint before adding
    // the requested margin. A stroke is part of the subtitle itself.
    let near = distance(seed, w, h);
    let stroke_radius = text_height * 0.35 * 10.;
    let lettering: Vec<bool> = near
        .iter()
        .enumerate()
        .map(|(i, &d)| {
            d <= 20
                || (d as f64 <= stroke_radius
                    && (rgb[i * 3..i * 3 + 3].iter().all(|&c| c < 180)
                        || rgb[i * 3..i * 3 + 3].iter().all(|&c| c > 225)))
        })
        .collect();
    let outside = distance(&lettering, w, h);
    let feather_end = (text_height * TEXT_MARGIN * 10.).max(10.);
    let known: Vec<bool> = outside.iter().map(|&d| d as f64 >= feather_end).collect();
    let order: Vec<usize> = (0..w * h).filter(|&i| !known[i]).collect();
    let mut colors = harmonic(rgb, &known, w, h);
    // Keep an untextured reference before copying spatial or temporal detail.
    if let Some(reference) = reference {
        reference.clone_from(&colors);
    }
    continue_vertical_edges(rgb, &known, &mut colors, w, h);
    restore_spatial_texture(rgb, &known, &mut colors, w, h);
    let detail = colors.clone();
    for &p in &order {
        let (x, y) = (p % w, p / w);
        let mut sum = [0usize; 3];
        let mut weight = 0usize;
        for dy in -2isize..=2 {
            for dx in -2isize..=2 {
                let xx = x as isize + dx;
                let yy = y as isize + dy;
                if xx < 0 || yy < 0 || xx >= w as isize || yy >= h as isize {
                    continue;
                }
                let q = yy as usize * w + xx as usize;
                let k = ((3 - dx.abs()) * (3 - dy.abs())) as usize;
                for c in 0..3 {
                    sum[c] += detail[q * 3 + c] as usize * k;
                }
                weight += k;
            }
        }
        for c in 0..3 {
            colors[p * 3 + c] = (detail[p * 3 + c] as f64 * 0.35
                + sum[c] as f64 / weight as f64 * 0.65)
                .round() as u8;
        }
    }
    for p in order {
        let fade = ((feather_end - outside[p] as f64) / (feather_end * 0.65)).clamp(0., 1.);
        let alpha = (255. * fade * fade * (3. - 2. * fade)).round() as u8;
        if alpha > 0 {
            rgba[p * 4..p * 4 + 3].copy_from_slice(&colors[p * 3..p * 3 + 3]);
            rgba[p * 4 + 3] = alpha;
        }
    }
    rgba
}

// Find the same patch of product in another frame. Score both the exposed
// top and bottom of the caption so a matching tablecloth alone cannot move
// the rim of a glass. Offsets refer to source pixels, before output scaling.
fn restore_matching_detail(
    current: &[u8],
    donor: &[u8],
    clearance: &[u32],
    patch: &mut [u8],
    w: usize,
    h: usize,
    best: &mut [f32],
) {
    const STEP: usize = 16;
    for cy in (0..h).step_by(STEP) {
        for cx in (0..w).step_by(STEP) {
            let x0 = cx.saturating_sub(STEP);
            let x1 = (cx + STEP + 1).min(w);
            let y0 = cy.saturating_sub(STEP);
            let y1 = (cy + STEP + 1).min(h);
            if !(y0..y1).any(|y| (x0..x1).any(|x| patch[(y * w + x) * 4 + 3] > 0)) {
                continue;
            }
            let mut anchors = [Vec::new(), Vec::new()];
            for x in (x0..x1).step_by(5) {
                for (side, direction) in [-1isize, 1].into_iter().enumerate() {
                    let mut used = 0;
                    for d in (4..=68).step_by(4) {
                        let y = cy as isize + direction * d;
                        if y < 0 || y >= h as isize {
                            break;
                        }
                        let p = y as usize * w + x;
                        if patch[p * 4 + 3] != 0 {
                            continue;
                        }
                        anchors[side].push((x as isize, y, p));
                        used += 1;
                        if used == 4 {
                            break;
                        }
                    }
                }
            }
            if anchors.iter().any(|a| a.len() < 8) {
                continue;
            }
            let score = |dx: isize, dy: isize| {
                let mut error = 0f32;
                for side in &anchors {
                    let mut sum = 0usize;
                    let mut count = 0usize;
                    for &(x, y, p) in side {
                        let xx = x + dx;
                        let yy = y + dy;
                        if xx < 0 || xx >= w as isize || yy < 0 || yy >= h as isize {
                            continue;
                        }
                        let q = yy as usize * w + xx as usize;
                        if clearance[q] < 130 {
                            continue;
                        }
                        for c in 0..3 {
                            sum += current[p * 3 + c].abs_diff(donor[q * 3 + c]) as usize;
                        }
                        count += 1;
                    }
                    if count * 4 < side.len() * 3 {
                        return f32::INFINITY;
                    }
                    error = error.max(sum as f32 / (3 * count) as f32);
                }
                error + 0.015 * (dx.abs() + dy.abs()) as f32
            };
            let mut offset = (0, 0);
            let mut error = score(0, 0);
            if error > 1.0 {
                for (radius, stride) in [(32, 8), (6, 2), (1, 1)] {
                    let center = offset;
                    for dy in (-radius..=radius).step_by(stride) {
                        for dx in (-radius..=radius).step_by(stride) {
                            let candidate = (center.0 + dx, center.1 + dy);
                            let cost = score(candidate.0, candidate.1);
                            if cost < error {
                                error = cost;
                                offset = candidate;
                            }
                        }
                    }
                }
            }
            if error >= 9. {
                continue;
            }
            let confidence = (1. - (error / 9.).powi(2)).powi(2);
            for y in y0..y1 {
                for x in x0..x1 {
                    let p = y * w + x;
                    if patch[p * 4 + 3] == 0 {
                        continue;
                    }
                    let xx = x as isize + offset.0;
                    let yy = y as isize + offset.1;
                    if xx < 0 || yy < 0 || xx >= w as isize || yy >= h as isize {
                        continue;
                    }
                    let q = yy as usize * w + xx as usize;
                    let ramp = |v: f32| {
                        let t = v.clamp(0., 1.);
                        t * t * (3. - 2. * t)
                    };
                    let window = ramp((STEP - x.abs_diff(cx)) as f32 / 8.)
                        * ramp((STEP - y.abs_diff(cy)) as f32 / 8.);
                    let weight = confidence * window * ramp((clearance[q] as f32 - 130.) / 80.);
                    if weight <= best[p] {
                        continue;
                    }
                    let gain = (weight - best[p]) / (1. - best[p]);
                    for c in 0..3 {
                        let i = p * 4 + c;
                        patch[i] = (patch[i] as f32
                            + (donor[q * 3 + c] as f32 - patch[i] as f32) * gain)
                            .round() as u8;
                    }
                    best[p] = weight;
                }
            }
        }
    }
}

// Detail recovery must not introduce dark lettering or misaligned edges
// that disagree with the smooth background fill. This test is independent of
// line width and connectivity and never changes coverage or feathering.
fn reject_dark_contamination(patch: &mut [u8], reference: &[u8]) {
    if reference.len() != patch.len() / 4 * 3 {
        return;
    }
    let luma = |p: &[u8]| 0.2126 * p[0] as f32 + 0.7152 * p[1] as f32 + 0.0722 * p[2] as f32;
    for (pixel, background) in patch.chunks_exact_mut(4).zip(reference.chunks_exact(3)) {
        if pixel[3] == 0 {
            continue;
        }
        let difference = luma(background) - luma(pixel);
        let t = ((difference - 16.) / 20.).clamp(0., 1.);
        let weight = t * t * (3. - 2. * t);
        for c in 0..3 {
            pixel[c] =
                (pixel[c] as f32 + (background[c] as f32 - pixel[c] as f32) * weight).round() as u8;
        }
    }
}

// A copied edge can become a thin black streak when neighboring frames do
// not align perfectly. Replace only dark strokes surrounded by agreeing,
// lighter pixels. Wide shadows and all pixels outside the repair stay intact.
fn remove_dark_streaks(source: &[u8], patch: &mut [u8], w: usize, h: usize, text_height: f64) {
    let composite: Vec<[u8; 3]> = (0..w * h)
        .map(|p| {
            let alpha = patch[p * 4 + 3] as f32 / 255.;
            std::array::from_fn(|c| {
                (patch[p * 4 + c] as f32 * alpha + source[p * 3 + c] as f32 * (1. - alpha)).round()
                    as u8
            })
        })
        .collect();
    let luminance = |color: [u8; 3]| {
        color[0] as f32 * 0.2126 + color[1] as f32 * 0.7152 + color[2] as f32 * 0.0722
    };
    let radius = (text_height * 0.1).round().clamp(2., 4.) as isize;
    for y in radius..h as isize - radius {
        for x in radius..w as isize - radius {
            let p = y as usize * w + x as usize;
            let center = luminance(composite[p]);
            if patch[p * 4 + 3] == 0 || center >= 70. {
                continue;
            }
            let mut replacement = None;
            let mut closest = f32::INFINITY;
            for (dx, dy) in [
                (radius, 0),
                (0, radius),
                (radius, radius),
                (radius, -radius),
            ] {
                let a = composite[(y + dy) as usize * w + (x + dx) as usize];
                let b = composite[(y - dy) as usize * w + (x - dx) as usize];
                if luminance(a) < center + 32. || luminance(b) < center + 32. {
                    continue;
                }
                let difference =
                    (0..3).map(|c| a[c].abs_diff(b[c]) as usize).sum::<usize>() as f32 / 3.;
                if difference < 32. && difference < closest {
                    replacement = Some(std::array::from_fn::<_, 3, _>(|c| {
                        ((a[c] as u16 + b[c] as u16) / 2) as u8
                    }));
                    closest = difference;
                }
            }
            if let Some(color) = replacement {
                patch[p * 4..p * 4 + 3].copy_from_slice(&color);
            }
        }
    }
}

// Cover the complete OCR word independently from the lifted glyphs. An
// outline-only matte can look complete while leaving colored strokes exposed.
fn cover_ocr_words(mask: &mut [bool], spec: &Spec, time: f64) {
    for word in spec.hints.iter().filter(|b| {
        !b.glyph && !b.letters.is_empty() && time >= b.start - 0.2 && time <= b.end + 0.2
    }) {
        let x = (word.x.floor() as isize).clamp(0, spec.width as isize) as usize;
        let y = (word.y.floor() as isize).clamp(0, spec.height as isize) as usize;
        let right = ((word.x + word.w).ceil() as isize).clamp(0, spec.width as isize) as usize;
        let bottom = ((word.y + word.h).ceil() as isize).clamp(0, spec.height as isize) as usize;
        if right <= x || bottom <= y {
            continue;
        }
        for yy in y..bottom {
            for xx in x..right {
                mask[yy * spec.width + xx] = true;
            }
        }
    }
}

fn hint_mask(spec: &Spec, time: f64) -> Vec<bool> {
    let mut mask = vec![false; spec.width * spec.height];
    cover_ocr_words(&mut mask, spec, time);
    mask
}

pub fn process(
    source: &Path,
    matte: &Path,
    output: &Path,
    spec: &Spec,
    fps: f64,
) -> Result<(), String> {
    let pixels = spec.width * spec.height;
    let count = fs::metadata(source).map_err(|e| e.to_string())?.len() as usize / (pixels * 3);
    if fs::metadata(matte).map_err(|e| e.to_string())?.len() as usize != count * pixels * 4 {
        return Err("Subtitle repair frame count does not match the source".into());
    }
    let mut reader = BufReader::new(File::open(matte).map_err(|e| e.to_string())?);
    let mut frame = vec![0; pixels * 4];
    let mut active = Vec::with_capacity(count);
    for _ in 0..count {
        reader.read_exact(&mut frame).map_err(|e| e.to_string())?;
        active.push(frame.chunks_exact(4).any(|p| p[3] > 16));
    }
    let mut previous = vec![None; count];
    let mut next = vec![None; count];
    let mut last = None;
    for i in 0..count {
        if active[i] {
            last = Some(i)
        }
        previous[i] = last;
    }
    last = None;
    for i in (0..count).rev() {
        if active[i] {
            last = Some(i)
        }
        next[i] = last;
    }
    File::create(output)
        .and_then(|f| f.set_len((count * pixels * 4) as u64))
        .map_err(|e| e.to_string())?;
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .min(4)
        .min(count.max(1));
    std::thread::scope(|scope| {
        let mut tasks = Vec::new();
        for worker in 0..workers {
            let active = &active;
            let previous = &previous;
            let next = &next;
            tasks.push(scope.spawn(move || -> Result<(), String> {
                let mut src = File::open(source).map_err(|e| e.to_string())?;
                let mut masks = File::open(matte).map_err(|e| e.to_string())?;
                let mut dst = OpenOptions::new()
                    .write(true)
                    .open(output)
                    .map_err(|e| e.to_string())?;
                let mut rgb = vec![0; pixels * 3];
                let mut donor_rgb = vec![0; pixels * 3];
                let mut best = vec![0.0; pixels];
                let mut reference = Vec::new();
                let mut rgba = vec![0; pixels * 4];
                let mut cache: HashMap<usize, Vec<bool>> = HashMap::new();
                for i in (worker..count).step_by(workers) {
                    src.seek(SeekFrom::Start((i * pixels * 3) as u64))
                        .map_err(|e| e.to_string())?;
                    src.read_exact(&mut rgb).map_err(|e| e.to_string())?;
                    let selected = if active[i] {
                        vec![i]
                    } else {
                        previous[i]
                            .into_iter()
                            .chain(next[i])
                            .filter(|&j| i.abs_diff(j) as f64 <= fps * 0.3)
                            .collect::<Vec<_>>()
                    };
                    let mut mask = vec![false; pixels];
                    if selected.is_empty() {
                        mask = hint_mask(spec, i as f64 / fps);
                    }
                    for &index in &selected {
                        if !cache.contains_key(&index) {
                            masks
                                .seek(SeekFrom::Start((index * pixels * 4) as u64))
                                .map_err(|e| e.to_string())?;
                            masks.read_exact(&mut rgba).map_err(|e| e.to_string())?;
                            cache.insert(index, rgba.chunks_exact(4).map(|p| p[3] > 16).collect());
                        }
                        for (a, b) in mask.iter_mut().zip(&cache[&index]) {
                            *a |= *b;
                        }
                    }
                    cover_ocr_words(&mut mask, spec, i as f64 / fps);
                    // Hold neighboring confirmed silhouettes across detection
                    // gaps; source text must never flash through a missed frame.
                    let mut repaired = inpaint_text(
                        &rgb,
                        &mask,
                        spec.width,
                        spec.height,
                        spec.glyph_h,
                        Some(&mut reference),
                    );
                    if !selected.is_empty() {
                        // Only borrow from frames with confirmed subtitles. An empty
                        // matte could also mean that the detector missed the text.
                        for delta in [8, -8, 24, -24] {
                            let Some(j) = i.checked_add_signed(delta) else {
                                continue;
                            };
                            if j >= count || !active[j] {
                                continue;
                            }
                            let (w, h) = (spec.width, spec.height);
                            masks
                                .seek(SeekFrom::Start((j * pixels * 4) as u64))
                                .map_err(|e| e.to_string())?;
                            masks.read_exact(&mut rgba).map_err(|e| e.to_string())?;
                            let mut donor_mask: Vec<_> =
                                rgba.chunks_exact(4).map(|p| p[3] > 16).collect();
                            cover_ocr_words(&mut donor_mask, spec, j as f64 / fps);
                            let safe = distance(&donor_mask, w, h);
                            src.seek(SeekFrom::Start((j * pixels * 3) as u64))
                                .map_err(|e| e.to_string())?;
                            src.read_exact(&mut donor_rgb).map_err(|e| e.to_string())?;
                            restore_matching_detail(
                                &rgb,
                                &donor_rgb,
                                &safe,
                                &mut repaired,
                                w,
                                h,
                                &mut best,
                            );
                        }
                    }
                    remove_dark_streaks(&rgb, &mut repaired, spec.width, spec.height, spec.glyph_h);
                    reject_dark_contamination(&mut repaired, &reference);
                    best.fill(0.0);
                    dst.seek(SeekFrom::Start((i * pixels * 4) as u64))
                        .map_err(|e| e.to_string())?;
                    dst.write_all(&repaired).map_err(|e| e.to_string())?;
                    if cache.len() > 8 {
                        cache.retain(|index, _| selected.contains(index));
                    }
                }
                Ok(())
            }));
        }
        for task in tasks {
            task.join()
                .map_err(|_| "Subtitle repair worker failed".to_string())??;
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covers_a_missed_colored_word_during_partial_detections_and_short_ocr_gaps() {
        let mut spec = Spec {
            width: 120,
            height: 40,
            glyph_h: 16.,
            hints: vec![
                super::super::caption_matte::Hint {
                    start: 0.,
                    end: 0.2,
                    x: 60.,
                    y: 10.,
                    w: 40.,
                    h: 16.,
                    glyph: false,
                    letters: vec!['T', 'E', 'X', 'T'],
                },
                super::super::caption_matte::Hint {
                    start: 0.55,
                    end: 0.7,
                    x: 60.,
                    y: 10.,
                    w: 40.,
                    h: 16.,
                    glyph: false,
                    letters: vec!['T', 'E', 'X', 'T'],
                },
            ],
        };
        for time in [0.1, 0.3, 0.5, 0.65] {
            let mut mask = vec![false; 120 * 40];
            mask[15 * 120 + 15] = true;
            cover_ocr_words(&mut mask, &spec, time);
            assert!(mask[15 * 120 + 15]);
            assert!((10..26).all(|y| (60..100).all(|x| mask[y * 120 + x])));
            assert!(!mask[15 * 120 + 45], "Gap between the words was covered");
        }
        assert!(!hint_mask(&spec, 1.2).iter().any(|&v| v));
        spec.hints[0].glyph = true;
        spec.hints[1].glyph = true;
        assert!(
            !hint_mask(&spec, 0.1).iter().any(|&v| v),
            "Glyph hints alone became opaque rectangles"
        );
    }

    #[test]
    fn rejects_wide_connected_fragments_without_changing_the_blur_mask() {
        let (w, h) = (64, 48);
        let mut reference = vec![170; w * h * 3];
        let mut patch = vec![0; w * h * 4];
        for y in 4..44 {
            for x in 4..60 {
                let p = y * w + x;
                let shadow = (40..58).contains(&x);
                let value = if shadow { 20 } else { 170 };
                reference[p * 3..p * 3 + 3].fill(value);
                patch[p * 4..p * 4 + 3].fill(value);
                patch[p * 4 + 3] = if x < 8 { 96 } else { 255 };
                // Wide, connected L-shaped outline fragments evade a thin-line filter.
                if (12..22).contains(&x) || ((20..28).contains(&y) && x < 38) {
                    patch[p * 4..p * 4 + 3].fill(15);
                }
            }
        }
        let alpha: Vec<_> = patch.chunks_exact(4).map(|p| p[3]).collect();
        let outside = patch[..w * 4].to_vec();
        reject_dark_contamination(&mut patch, &reference);
        assert_eq!(&patch[(16 * w + 16) * 4..(16 * w + 16) * 4 + 3], &[170; 3]);
        assert_eq!(patch[(24 * w + 30) * 4], 170, "Connected fragment survived");
        assert_eq!(
            patch[(24 * w + 50) * 4],
            20,
            "Existing broad shadow was changed"
        );
        assert_eq!(
            patch[(30 * w + 30) * 4],
            170,
            "Unaffected repair color changed"
        );
        assert_eq!(
            alpha,
            patch.chunks_exact(4).map(|p| p[3]).collect::<Vec<_>>()
        );
        assert_eq!(outside, patch[..w * 4]);
    }

    #[test]
    fn removes_thin_black_streaks_but_preserves_broad_shadows_and_the_mask() {
        let (w, h) = (64, 48);
        let source = vec![170; w * h * 3];
        let mut patch = vec![0; w * h * 4];
        for y in 8..40 {
            for x in 8..56 {
                let p = y * w + x;
                let value = if x == 20 || (35..49).contains(&x) {
                    12
                } else {
                    170
                };
                patch[p * 4..p * 4 + 3].fill(value);
                patch[p * 4 + 3] = 255;
            }
        }
        let alpha: Vec<_> = patch.chunks_exact(4).map(|p| p[3]).collect();
        remove_dark_streaks(&source, &mut patch, w, h, 24.);
        assert!(
            patch[(24 * w + 20) * 4] > 150,
            "Single-pixel black line survived"
        );
        assert_eq!(patch[(24 * w + 42) * 4], 12, "Broad shadow was removed");
        assert_eq!(
            alpha,
            patch.chunks_exact(4).map(|p| p[3]).collect::<Vec<_>>()
        );
        assert_eq!(patch[0], 0, "Cleanup touched footage outside the mask");
    }

    #[test]
    fn restores_revealed_texture_only_when_surroundings_match() {
        let (w, h) = (64, 96);
        let clean: Vec<u8> = (0..w * h)
            .flat_map(|i| [if (i % w + i / w) % 2 == 0 { 80 } else { 160 }; 3])
            .collect();
        let mask: Vec<bool> = (0..w * h)
            .map(|p| (20..44).contains(&(p % w)) && (40..56).contains(&(p / w)))
            .collect();
        let mut current = clean.clone();
        for (i, &covered) in mask.iter().enumerate() {
            if covered {
                current[i * 3..i * 3 + 3].fill(255);
            }
        }
        let patch = inpaint(&current, &mask, w, h);
        let mid = (48 * w + 32) * 4;
        let mut restored = patch.clone();
        let clear = vec![1000; w * h];
        restore_matching_detail(
            &current,
            &clean,
            &clear,
            &mut restored,
            w,
            h,
            &mut vec![0.; w * h],
        );
        assert_eq!(restored[mid], clean[mid / 4 * 3]);
        let mut across_cut = patch.clone();
        restore_matching_detail(
            &current,
            &vec![230; w * h * 3],
            &clear,
            &mut across_cut,
            w,
            h,
            &mut vec![0.; w * h],
        );
        assert_eq!(across_cut, patch);
    }

    #[test]
    fn aligns_shifted_frames_before_restoring_hidden_detail() {
        let (w, h) = (144, 112);
        let clean: Vec<u8> = (0..w * h)
            .flat_map(|i| {
                let x = i % w;
                let y = i / w;
                let value = (45 + (x * 19 + y * 13 + x * y / 9) % 160) as u8;
                [value; 3]
            })
            .collect();
        let mask: Vec<bool> = (0..w * h)
            .map(|p| (42..96).contains(&(p % w)) && (47..65).contains(&(p / w)))
            .collect();
        let mut current = clean.clone();
        let mut donor = vec![0; w * h * 3];
        for i in 0..w * h {
            if mask[i] {
                current[i * 3..i * 3 + 3].fill(255);
            }
            if i % w + 16 < w && i / w + 8 < h {
                let j = i + 8 * w + 16;
                donor[j * 3..j * 3 + 3].copy_from_slice(&clean[i * 3..i * 3 + 3]);
            }
        }
        let mut patch = inpaint(&current, &mask, w, h);
        let error = |rgba: &[u8]| {
            (0..w * h)
                .filter(|&p| mask[p])
                .map(|p| rgba[p * 4].abs_diff(clean[p * 3]) as usize)
                .sum::<usize>()
        };
        let before = error(&patch);
        restore_matching_detail(
            &current,
            &donor,
            &vec![1000; w * h],
            &mut patch,
            w,
            h,
            &mut vec![0.; w * h],
        );
        assert!(
            error(&patch) < before / 5,
            "motion alignment failed to recover the revealed texture"
        );
    }
    #[test]
    fn feather_stays_inside_fifteen_percent_of_the_text_footprint() {
        let (w, h) = (160, 80);
        let mut rgb = vec![220; w * h * 3];
        let mut text = vec![false; w * h];
        for y in 30..50 {
            for x in (20..40).chain(100..120) {
                text[y * w + x] = true;
                rgb[(y * w + x) * 3..(y * w + x) * 3 + 3].fill(0);
            }
        }
        let patch = inpaint_text(&rgb, &text, w, h, 20., None);
        for p in 0..w * h {
            let (x, y) = (p % w, p / w);
            let inside = (15..45).contains(&x) || (95..125).contains(&x);
            if !inside || !(25..55).contains(&y) {
                assert_eq!(patch[p * 4 + 3], 0);
            }
        }
        assert_eq!(patch[(40 * w + 30) * 4 + 3], 255);
        assert!(patch[(40 * w + 16) * 4 + 3] < patch[(40 * w + 18) * 4 + 3]);
        assert_eq!(
            patch[(40 * w + 70) * 4 + 3],
            0,
            "Gap between words was blurred"
        );
    }

    #[test]
    fn repairs_letter_edges_without_changing_the_surrounding_picture() {
        let (w, h) = (160, 90);
        let mut clean = vec![0u8; w * h * 3];
        for y in 0..h {
            for x in 0..w {
                clean[(y * w + x) * 3..(y * w + x) * 3 + 3].copy_from_slice(&[
                    (40 + x) as u8,
                    (60 + y) as u8,
                    (70 + x / 2) as u8,
                ]);
            }
        }
        let mut source = clean.clone();
        let mut mask = vec![false; w * h];
        for y in 31..59 {
            for x in 61..79 {
                source[(y * w + x) * 3..(y * w + x) * 3 + 3].fill(0);
            }
        }
        for y in 35..55 {
            for x in 65..75 {
                source[(y * w + x) * 3..(y * w + x) * 3 + 3].fill(255);
                mask[y * w + x] = true;
            }
        }
        let patch = inpaint(&source, &mask, w, h);
        let mut error = 0usize;
        let mut changed = 0;
        for p in 0..w * h {
            let a = patch[p * 4 + 3] as f64 / 255.;
            if a > 0. {
                changed += 1;
            }
            for c in 0..3 {
                let repaired = source[p * 3 + c] as f64 * (1. - a) + patch[p * 4 + c] as f64 * a;
                error += (repaired - clean[p * 3 + c] as f64).abs().round() as usize;
                if p % w < 50 || p % w > 90 || p / w < 20 || p / w > 70 {
                    assert_eq!(
                        a, 0.,
                        "Repair touched the picture outside the text neighborhood"
                    );
                }
            }
        }
        assert!(
            error < changed * 3 * 3,
            "Repair failed to restore a smooth hidden background: {error}/{changed}"
        );
        assert!(
            changed < w * h / 8,
            "Repair still covers a wide subtitle strip"
        );
    }
}
