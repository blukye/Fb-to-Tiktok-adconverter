//! Local source-text inpainting. Only the subtitle silhouette and a small soft
//! margin are replaced; the rest of the original frame remains untouched.
use super::caption_matte::Spec;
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

pub fn inpaint(rgb: &[u8], seed: &[bool], w: usize, h: usize) -> Vec<u8> {
    let mut rgba = vec![0; w * h * 4];
    if !seed.iter().any(|&v| v) {
        return rgba;
    }
    // Eight pixels cover the source outline/compression fringe; three additional
    // pixels blend the reconstructed background into the untouched footage.
    let outside = distance(seed, w, h);
    let known: Vec<bool> = outside.iter().map(|&d| d >= 110).collect();
    let order: Vec<usize> = (0..w * h).filter(|&i| !known[i]).collect();
    let colors = harmonic(rgb, &known, w, h);
    for p in order {
        let fade = ((110. - outside[p] as f64) / 30.).clamp(0., 1.);
        let alpha = (255. * fade * fade * (3. - 2. * fade)).round() as u8;
        if alpha > 0 {
            rgba[p * 4..p * 4 + 3].copy_from_slice(&colors[p * 3..p * 3 + 3]);
            rgba[p * 4 + 3] = alpha;
        }
    }
    rgba
}

fn hint_mask(spec: &Spec, time: f64) -> Vec<bool> {
    let mut mask = vec![false; spec.width * spec.height];
    let words: Vec<_> = spec
        .hints
        .iter()
        .filter(|b| !b.glyph && !b.letters.is_empty())
        .collect();
    let nearest = words.iter().min_by(|a, b| {
        ((a.start + a.end) / 2. - time)
            .abs()
            .total_cmp(&((b.start + b.end) / 2. - time).abs())
    });
    for b in words.iter().filter(|b| {
        (time >= b.start - 0.2 && time <= b.end + 0.2)
            || nearest.is_some_and(|n| (b.start - n.start).abs() < 0.001)
    }) {
        let x = (b.x.floor() as isize).clamp(0, spec.width as isize) as usize;
        let y = (b.y.floor() as isize).clamp(0, spec.height as isize) as usize;
        let right = ((b.x + b.w).ceil() as isize).clamp(0, spec.width as isize) as usize;
        let bottom = ((b.y + b.h).ceil() as isize).clamp(0, spec.height as isize) as usize;
        for yy in y..bottom {
            for xx in x..right {
                mask[yy * spec.width + xx] = true;
            }
        }
    }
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
                let mut rgba = vec![0; pixels * 4];
                let mut cache: HashMap<usize, Vec<bool>> = HashMap::new();
                for i in (worker..count).step_by(workers) {
                    src.seek(SeekFrom::Start((i * pixels * 3) as u64))
                        .map_err(|e| e.to_string())?;
                    src.read_exact(&mut rgb).map_err(|e| e.to_string())?;
                    let selected = if active[i] {
                        vec![i]
                    } else {
                        previous[i].into_iter().chain(next[i]).collect::<Vec<_>>()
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
                    // Hold neighboring confirmed silhouettes across detection
                    // gaps; source text must never flash through a missed frame.
                    let repaired = inpaint(&rgb, &mask, spec.width, spec.height);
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
