// x86-64 FMA CPU kernel for one fixed Qwen3-ForcedAligner checkpoint.
// FP32 accumulation; weights widened exactly from the high 16 bits of each IEEE 754 float.
use std::{arch::x86_64::*, thread};

pub const WORKERS: usize = 6;
// Only enter intrinsics after checking host support, not just the build CPU.
// The portable kernel also covers older x64 hardware without AVX2/FMA.
fn accelerated() -> bool {
    is_x86_feature_detected!("avx2") && is_x86_feature_detected!("fma")
}

const BK: usize = 256;
const MR: usize = 6;
const NR: usize = 16;

// A is [m,k]. P is a packed panel [bk,16]. C is a padded [ceil(m/6)*6,16] tile.
// The padding rows reuse the last input row and are discarded.
#[target_feature(enable = "avx2,fma")]
unsafe fn update(a: &[f32], m: usize, k: usize, off: usize, p: &[f32], c: &mut [f32]) {
    debug_assert_eq!(a.len(), m * k);
    debug_assert!(off + p.len() / NR <= k);
    for (i, out) in c.chunks_exact_mut(MR * NR).enumerate() {
        let mut rows = [a.as_ptr(); MR];
        let mut s = [_mm256_setzero_ps(); MR * 2];
        for r in 0..MR {
            rows[r] = a.as_ptr().add((i * MR + r).min(m - 1) * k + off);
            s[r * 2] = _mm256_loadu_ps(out.as_ptr().add(r * NR));
            s[r * 2 + 1] = _mm256_loadu_ps(out.as_ptr().add(r * NR + 8));
        }
        for (t, b) in p.chunks_exact(NR).enumerate() {
            let b0 = _mm256_loadu_ps(b.as_ptr());
            let b1 = _mm256_loadu_ps(b.as_ptr().add(8));
            for r in 0..MR {
                let x = _mm256_set1_ps(*rows[r].add(t));
                s[r * 2] = _mm256_fmadd_ps(b0, x, s[r * 2]);
                s[r * 2 + 1] = _mm256_fmadd_ps(b1, x, s[r * 2 + 1]);
            }
        }
        for r in 0..MR * 2 {
            _mm256_storeu_ps(out.as_mut_ptr().add(8 * r), s[r]);
        }
    }
}

// A [m,k] times W [n,k]^T; rows contain consecutive channels.
// Workers own disjoint output-channel panels and pack each weight exactly once.
pub fn linear(a: &[f32], w: &[f32], n: usize, b: Option<&[f32]>) -> Vec<f32> {
    let k = w.len() / n;
    let m = a.len() / k;
    assert!(m > 0 && n > 0 && w.len() == n * k && a.len() == m * k);
    if let Some(bias) = b {
        assert_eq!(bias.len(), n);
    }
    if !accelerated() {
        let mut out = vec![0.; m * n];
        for (src, dst) in a.chunks_exact(k).zip(out.chunks_exact_mut(n)) {
            for (i, row) in w.chunks_exact(k).enumerate() {
                dst[i] = src.iter().zip(row).map(|(x, y)| x * y).sum::<f32>()
                    + b.map_or(0., |bias| bias[i]);
            }
        }
        return out;
    }
    let stride = m.next_multiple_of(MR) * NR;
    let blocks = n.div_ceil(NR);
    let batch = blocks.div_ceil(WORKERS);
    let mut tmp = vec![0.0; blocks * stride];
    thread::scope(|s| {
        for (chunk, dst) in tmp.chunks_mut(batch * stride).enumerate() {
            s.spawn(move || {
                let mut p = vec![0.; BK * NR];
                for (i, tile) in dst.chunks_exact_mut(stride).enumerate() {
                    let j = (chunk * batch + i) * NR;
                    let width = (n - j).min(NR);
                    if let Some(bias) = b {
                        for row in tile.chunks_exact_mut(NR) {
                            row[..width].copy_from_slice(&bias[j..j + width]);
                        }
                    }
                    for start in (0..k).step_by(BK) {
                        let take = (k - start).min(BK);
                        for r in 0..width {
                            let idx = (j + r) * k + start;
                            for (t, &v) in w[idx..idx + take].iter().enumerate() {
                                p[t * NR + r] = v;
                            }
                        }
                        // All full and partial panels have a 16-wide allocation.
                        // SAFETY: host checked above. Each packed row has NR entries,
                        // the tile is MR-padded, and start+take never exceeds k.
                        unsafe {
                            update(a, m, k, start, &p[..take * NR], tile);
                        }
                    }
                }
            });
        }
    });
    let mut out = vec![0.; m * n];
    for (i, tile) in tmp.chunks_exact(stride).enumerate() {
        let j = i * NR;
        let len = (n - j).min(NR);
        for (dst, row) in out.chunks_exact_mut(n).zip(tile.chunks_exact(NR)) {
            dst[j..j + len].copy_from_slice(&row[..len]);
        }
    }
    out
}

// Both head sizes (64 and 128) are divisible by 8. No masking via elapsed durations.
#[inline]
fn score(q: &[f32], k: &[f32]) -> f32 {
    debug_assert!(q.len() == k.len() && q.len() % 8 == 0);
    if !accelerated() {
        return q.iter().zip(k).map(|(x, y)| x * y).sum();
    }
    // SAFETY: both slices are fixed-width, and the CPU check includes FMA.
    unsafe { vector_score(q, k) }
}

#[target_feature(enable = "avx2,fma")]
unsafe fn vector_score(q: &[f32], k: &[f32]) -> f32 {
    let mut v = _mm256_setzero_ps();
    for (a, b) in q.chunks_exact(8).zip(k.chunks_exact(8)) {
        v = _mm256_fmadd_ps(_mm256_loadu_ps(a.as_ptr()), _mm256_loadu_ps(b.as_ptr()), v);
    }
    let mut accum = [0.0; 8];
    _mm256_storeu_ps(accum.as_mut_ptr(), v);
    accum.iter().sum()
}

#[target_feature(enable = "avx2,fma")]
unsafe fn add_scaled(dst: &mut [f32], src: &[f32], scale: f32) {
    let factor = _mm256_set1_ps(scale);
    for (y, x) in dst.chunks_exact_mut(8).zip(src.chunks_exact(8)) {
        let sum = _mm256_fmadd_ps(
            _mm256_loadu_ps(x.as_ptr()),
            factor,
            _mm256_loadu_ps(y.as_ptr()),
        );
        _mm256_storeu_ps(y.as_mut_ptr(), sum);
    }
}

// Audio uses 16 independent bidirectional heads, 8-second blocks (104 features).
// Text uses 16 causal heads sharing 8 K/V heads and sees all preceding audio.
pub fn attention(q: &[f32], k: &[f32], v: &[f32], causal: bool) -> Vec<f32> {
    let dim = if causal { 128 } else { 64 };
    let groups = if causal { 2 } else { 1 };
    let scale = 1.0 / (dim as f32).sqrt();
    let nq = dim * 16;
    let nk = nq / groups;
    let m = q.len() / nq;
    assert!(m > 0 && q.len() == m * nq && k.len() == m * nk && v.len() == k.len());
    let mut out = vec![0.; q.len()];
    // Work in contiguous head-major K and V for cache locality.
    let mut kt = vec![0.; k.len()];
    let mut vt = vec![0.; v.len()];
    for i in 0..m {
        for h in 0..16 / groups {
            let t = (h * m + i) * dim;
            let u = i * nk + h * dim;
            kt[t..t + dim].copy_from_slice(&k[u..u + dim]);
            vt[t..t + dim].copy_from_slice(&v[u..u + dim]);
        }
    }
    let per = m.div_ceil(WORKERS);
    thread::scope(|s| {
        for (worker, chunk) in out.chunks_mut(per * nq).enumerate() {
            let keys = &kt;
            let vals = &vt;
            s.spawn(move || {
                let mut scores = vec![0.; m];
                for h in 0..16 {
                    let base = (h / groups) * m;
                    for (r, row) in chunk.chunks_exact_mut(nq).enumerate() {
                        let i = worker * per + r;
                        let (start, end) = if causal {
                            (0, i + 1)
                        } else {
                            ((i / 104) * 104, ((i / 104 + 1) * 104).min(m))
                        };
                        let ix = i * nq + h * dim;
                        let query = &q[ix..ix + dim];
                        let mut top = f32::NEG_INFINITY;
                        for j in start..end {
                            let x = (base + j) * dim;
                            let z = score(query, &keys[x..x + dim]) * scale;
                            scores[j] = z;
                            top = top.max(z);
                        }
                        let mut sum = 0.;
                        for z in &mut scores[start..end] {
                            *z = (*z - top).exp();
                            sum += *z;
                        }
                        let y = &mut row[h * dim..(h + 1) * dim];
                        for j in start..end {
                            let prob = scores[j] / sum;
                            let x = (base + j) * dim;
                            let values = &vals[x..x + dim];
                            if accelerated() {
                                // SAFETY: feature-checked, equal disjoint slices of 64 or 128 elements.
                                unsafe { add_scaled(y, values, prob) };
                            } else {
                                for (d, &val) in y.iter_mut().zip(values) {
                                    *d += val * prob;
                                }
                            }
                        }
                    }
                }
            });
        }
    });
    out
}

#[test]
fn panel_tails_and_bias() {
    let (m, n, k) = (19, 88, 333);
    let a = (0..m * k)
        .map(|i| ((i % 13) as f32 - 6.) / 8.)
        .collect::<Vec<_>>();
    let w = (0..n * k)
        .map(|i| ((i % 7) as f32 - 3.) / 16.)
        .collect::<Vec<_>>();
    let b = (0..n).map(|i| i as f32).collect::<Vec<_>>();
    let y = linear(&a, &w, n, Some(&b));
    for i in 0..m {
        for j in 0..n {
            let value = (0..k).fold(b[j], |z, t| z + a[i * k + t] * w[j * k + t]);
            assert_eq!(value, y[i * n + j]);
        }
    }
}
