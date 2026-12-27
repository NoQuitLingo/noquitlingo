// Qwen3-ForcedAligner-0.6B-hf at c07281df: bounded, single-clip CPU forward pass.
// Layout: Transformers 5.17 Qwen3 ASR audio tower + Qwen3 token classifier.
// Inputs are the verified BF16 weights and tokenizer, not ASR probabilities.
mod kernel;
use kernel::{attention, linear};
use std::{
    collections::HashMap,
    ffi::OsString,
    fs::File,
    io::{Read, Seek, SeekFrom},
    os::windows::ffi::OsStringExt,
    slice,
};

const D: usize = 1024;
const TS: usize = 151705;
const AUDIO: usize = 151676;
const LABELS: usize = 5000;

struct Weights {
    file: File,
    // Safetensors absolute offsets and flattened [out,in] shapes, not copied parameters.
    table: HashMap<String, (u64, usize, usize)>,
}

impl Weights {
    fn open(path: &OsString, index: &str) -> Self {
        let file = File::open(path).unwrap();
        let mut table = HashMap::new();
        for line in index.lines() {
            let mut it = line.split_whitespace();
            let name = it.next().unwrap().to_string();
            let offset: u64 = it.next().unwrap().parse().unwrap();
            let rows: usize = it.next().unwrap().parse().unwrap();
            let cols: usize = it.next().unwrap().parse().unwrap();
            assert!(rows > 0 && rows <= 152064 && cols > 0 && cols <= 7680);
            assert!(
                offset <= 1_835_545_960
                    && rows * cols <= 155_713_536
                    && offset + (rows * cols * 2) as u64 <= 1_835_545_960
            );
            table.insert(name, (offset, rows, cols));
        }
        assert_eq!(table.len(), 708);
        Self { file, table }
    }

    // Stream only the current layer; no fp32 checkpoint or second model on disk.
    fn load(&self, offset: u64, len: usize) -> Vec<f32> {
        let mut f = &self.file;
        f.seek(SeekFrom::Start(offset)).unwrap();
        let mut buf = vec![0; len * 2];
        f.read_exact(&mut buf).unwrap();
        buf.chunks_exact(2)
            .map(|s| f32::from_le_bytes([0, 0, s[0], s[1]]))
            .collect()
    }
    fn get(&self, name: &str) -> Vec<f32> {
        let (offset, n, k) = self.table[name];
        self.load(offset, n * k)
    }
    fn embedding(&self, id: usize) -> Vec<f32> {
        let (offset, n, k) = self.table["model.language_model.embed_tokens.weight"];
        assert!(id < n && k == D);
        self.load(offset + (id * k * 2) as u64, k)
    }
    fn project(&self, x: &[f32], name: &str) -> Vec<f32> {
        let wn = format!("{name}.weight");
        let bn = format!("{name}.bias");
        let (_, n, _) = self.table[&wn];
        let b = self.table.contains_key(&bn).then(|| self.get(&bn));
        linear(x, &self.get(&wn), n, b.as_deref())
    }
    fn norm(&self, x: &[f32], name: &str) -> Vec<f32> {
        let weight = self.get(&format!("{name}.weight"));
        let bn = format!("{name}.bias");
        let bias = self.table.contains_key(&bn).then(|| self.get(&bn));
        let dim = weight.len();
        assert_eq!(x.len() % dim, 0);
        let mut y = x.to_vec();
        for row in y.chunks_exact_mut(dim) {
            // Audio LayerNorm uses 1e-5; Qwen3 RMSNorm uses 1e-6, including Q/K per-head.
            let mean = if bias.is_some() {
                row.iter().map(|v| *v as f64).sum::<f64>() / dim as f64
            } else {
                0.
            };
            let sq = row.iter().map(|v| (*v as f64 - mean).powi(2)).sum::<f64>() / dim as f64;
            let scale = (sq + if bias.is_some() { 1e-5 } else { 1e-6 })
                .sqrt()
                .recip() as f32;
            for (i, v) in row.iter_mut().enumerate() {
                let z = (*v - mean as f32) * scale;
                *v = if let Some(b) = &bias {
                    z * weight[i] + b[i]
                } else {
                    z * weight[i]
                };
            }
        }
        y
    }
}

extern "C" {
    fn erff(x: f32) -> f32;
}
fn gelu(mut x: Vec<f32>) -> Vec<f32> {
    // Standard Windows C runtime erf, not the tanh/QuickGELU approximation.
    for v in &mut x {
        *v *= 0.5 * (1.0 + unsafe { erff(*v * std::f32::consts::FRAC_1_SQRT_2) });
    }
    x
}
fn add(x: &mut [f32], y: Vec<f32>) {
    assert_eq!(x.len(), y.len());
    for (a, b) in x.iter_mut().zip(y) {
        *a += b;
    }
}

// Periodic Hann, 400-sample centered 160-hop power STFT with reflected edges,
// 128 Slaney-normalized filters. Direct DFT via GEMM, omitting the final frame.
fn mel(pcm: &[f32]) -> (Vec<f32>, usize) {
    let frames = pcm.len() / 160;
    assert!(frames >= 2);
    let mut wave = vec![0.; frames * 400];
    for (i, row) in wave.chunks_exact_mut(400).enumerate() {
        for (j, x) in row.iter_mut().enumerate() {
            let t = (i * 160 + j).abs_diff(200);
            *x = pcm[if t < pcm.len() {
                t
            } else {
                2 * pcm.len() - 2 - t
            }];
        }
    }
    let mut dft = vec![0.; 402 * 400];
    let tau = std::f64::consts::TAU;
    for k in 0..201 {
        for j in 0..400 {
            let window = 0.5 * (1.0 - (tau * j as f64 / 400.).cos());
            let (s, c) = (-tau * (k * j) as f64 / 400.).sin_cos();
            dft[2 * k * 400 + j] = (window * c) as f32;
            dft[(2 * k + 1) * 400 + j] = (window * s) as f32;
        }
    }
    let z = linear(&wave, &dft, 402, None);
    let power: Vec<f32> = z
        .chunks_exact(2)
        .map(|p| p[0] * p[0] + p[1] * p[1])
        .collect();
    let edge = |i: usize| {
        let step = 6.4f64.ln() / 27.;
        let v = i as f64 * (15. + 8f64.ln() / step) / 129.;
        if v < 15. {
            v * 200. / 3.
        } else {
            1000. * ((v - 15.) * step).exp()
        }
    };
    let mut bank = vec![0.; 128 * 201];
    for i in 0..128 {
        let (l, m, r) = (edge(i), edge(i + 1), edge(i + 2));
        for j in 0..201 {
            let hz = j as f64 * 40.;
            bank[i * 201 + j] =
                (((hz - l) / (m - l)).min((r - hz) / (r - m)).max(0.) * 2. / (r - l)) as f32;
        }
    }
    let mut spec = linear(&power, &bank, 128, None);
    let mut top = f32::NEG_INFINITY;
    for v in &mut spec {
        *v = v.max(1e-10).log10();
        top = top.max(*v);
    }
    // The HF processor pads in *feature* space, AFTER dynamic-range compression.
    let mut chunks = vec![0.; frames.div_ceil(100) * 128 * 100];
    for i in 0..frames {
        for f in 0..128 {
            chunks[((i / 100) * 128 + f) * 100 + i % 100] =
                (spec[i * 128 + f].max(top - 8.) + 4.) / 4.;
        }
    }
    (chunks, frames)
}

struct Conv {
    input: usize,
    weight: Vec<f32>,
    bias: Vec<f32>,
}
impl Conv {
    fn new(w: &Weights, i: usize) -> Self {
        let name = format!("model.audio_tower.conv2d{i}");
        let raw = w.get(&format!("{name}.weight"));
        let bias = w.get(&format!("{name}.bias"));
        let input = if i == 1 { 1 } else { 480 };
        let mut weight = vec![0.; raw.len()];
        // [out,in,3,3] -> [out,3,3,in] for contiguous im2col.
        for out in 0..480 {
            for c in 0..input {
                for pos in 0..9 {
                    weight[(out * 9 + pos) * input + c] = raw[(out * input + c) * 9 + pos];
                }
            }
        }
        Self {
            input,
            weight,
            bias,
        }
    }
    fn run(&self, x: &[f32], nf: usize, nt: usize) -> Vec<f32> {
        let c = self.input;
        let frames = x.len() / (nf * nt * c);
        let (of, ot) = (nf.div_ceil(2), nt.div_ceil(2));
        let mut patch = vec![0.; frames * of * ot * c * 9];
        for batch in 0..frames {
            for f in 0..of {
                for t in 0..ot {
                    for a in 0..3 {
                        let fi = (2 * f + a).wrapping_sub(1);
                        if fi >= nf {
                            continue;
                        }
                        for b in 0..3 {
                            let ti = (2 * t + b).wrapping_sub(1);
                            if ti >= nt {
                                continue;
                            }
                            let src = ((batch * nf + fi) * nt + ti) * c;
                            let dst = (((batch * of + f) * ot + t) * 9 + 3 * a + b) * c;
                            patch[dst..dst + c].copy_from_slice(&x[src..src + c]);
                        }
                    }
                }
            }
        }
        gelu(linear(&patch, &self.weight, 480, Some(&self.bias)))
    }
}

fn encode(w: &Weights, pcm: &[f32]) -> Vec<f32> {
    let (spec, frames) = mel(pcm);

    let convs = [Conv::new(w, 1), Conv::new(w, 2), Conv::new(w, 3)];
    let mut features = Vec::new();
    // Bound temporary storage for the 480-channel stride-2 CNN.
    for batch in spec.chunks(4 * 128 * 100) {
        let mut feat = batch.to_vec();
        for (conv, (f, t)) in convs.iter().zip([(128, 100), (64, 50), (32, 25)]) {
            feat = conv.run(&feat, f, t);
        }
        // [chunk,freq,time,channel] -> [chunk,time,channel,freq].
        for chunk in feat.chunks_exact(16 * 13 * 480) {
            for t in 0..13 {
                for c in 0..480 {
                    for f in 0..16 {
                        features.push(chunk[(f * 13 + t) * 480 + c]);
                    }
                }
            }
        }
    }
    let count = frames / 100 * 13 + (frames % 100).div_ceil(8);
    features.truncate(count * 7680);
    let mut h = w.project(&features, "model.audio_tower.conv_out");
    for (t, row) in h.chunks_exact_mut(D).enumerate() {
        for i in 0..512 {
            let phase = (t % 13) as f32 * 10000f32.powf(-(i as f32) / 511.);
            let (s, c) = phase.sin_cos();
            row[i] += s;
            row[i + 512] += c;
        }
    }
    for i in 0..24 {
        let layer = format!("model.audio_tower.layers.{i}");
        let x = w.norm(&h, &format!("{layer}.self_attn_layer_norm"));
        let q = w.project(&x, &format!("{layer}.self_attn.q_proj"));
        let k = w.project(&x, &format!("{layer}.self_attn.k_proj"));
        let v = w.project(&x, &format!("{layer}.self_attn.v_proj"));
        let out = attention(&q, &k, &v, false);
        add(
            &mut h,
            w.project(&out, &format!("{layer}.self_attn.out_proj")),
        );
        let x = w.norm(&h, &format!("{layer}.final_layer_norm"));
        let x = gelu(w.project(&x, &format!("{layer}.fc1")));
        add(&mut h, w.project(&x, &format!("{layer}.fc2")));
    }
    let x = w.norm(&h, "model.audio_tower.ln_post");
    let x = gelu(w.project(&x, "model.multi_modal_projector.linear_1"));
    w.project(&x, "model.multi_modal_projector.linear_2")
}

fn rope(x: &mut [f32], heads: usize, angles: &[(f32, f32)]) {
    for (h, row) in x.chunks_exact_mut(128).enumerate() {
        let pos = h / heads;
        for i in 0..64 {
            let (s, c) = angles[pos * 64 + i];
            let (a, b) = (row[i], row[i + 64]);
            row[i] = c * a - s * b;
            row[i + 64] = s * a + c * b;
        }
    }
}

// One non-generative classification pass. Causal attention within the text model
// is not the same thing as autoregressive decoding. There is no LM vocabulary head.
fn classify(w: &Weights, audio: &[f32], ids: &[usize]) -> Vec<f32> {
    let mut h = Vec::with_capacity(ids.len() * D);
    let mut pos = 0;
    for &id in ids {
        if id == AUDIO {
            h.extend_from_slice(&audio[pos..pos + D]);
            pos += D;
        } else {
            h.extend(w.embedding(id));
        }
    }
    assert_eq!(pos, audio.len());
    assert!(ids.len() <= 8192);
    let angles = (0..ids.len() * 64)
        .map(|i| {
            let freq = 1. / 1e6f32.powf((i % 64) as f32 / 64.);
            ((i / 64) as f32 * freq).sin_cos()
        })
        .collect::<Vec<_>>();
    for i in 0..28 {
        let layer = format!("model.language_model.layers.{i}");
        let x = w.norm(&h, &format!("{layer}.input_layernorm"));
        let att = format!("{layer}.self_attn");
        let mut q = w.norm(
            &w.project(&x, &format!("{att}.q_proj")),
            &format!("{att}.q_norm"),
        );
        let mut k = w.norm(
            &w.project(&x, &format!("{att}.k_proj")),
            &format!("{att}.k_norm"),
        );
        let v = w.project(&x, &format!("{att}.v_proj"));
        rope(&mut q, 16, &angles);
        rope(&mut k, 8, &angles);
        add(
            &mut h,
            w.project(&attention(&q, &k, &v, true), &format!("{att}.o_proj")),
        );
        let x = w.norm(&h, &format!("{layer}.post_attention_layernorm"));
        let mut gate = w.project(&x, &format!("{layer}.mlp.gate_proj"));
        let up = w.project(&x, &format!("{layer}.mlp.up_proj"));
        for (g, u) in gate.iter_mut().zip(up) {
            *g = *g / (1. + (-*g).exp()) * u;
        }
        add(&mut h, w.project(&gate, &format!("{layer}.mlp.down_proj")));
    }
    // score is token-wise; gather only where HF would read logits.
    let selected = ids
        .iter()
        .zip(h.chunks_exact(D))
        .filter(|(id, _)| **id == TS)
        .flat_map(|(_, row)| row.iter().copied())
        .collect::<Vec<_>>();
    w.project(&w.norm(&selected, "model.language_model.norm"), "score")
}

/// Synchronous call inside the disposable desktop utility; no disk intermediates.
/// Safety: the caller supplies separate, live, correctly sized/aligned buffers.
/// Each timestamp has LABELS logits. Never supply a truncated set to the decoder.
#[no_mangle]
pub unsafe extern "C" fn qwen_align(
    path: *const u16,
    path_len: usize,
    index: *const u8,
    index_len: usize,
    audio: *const f32,
    samples: usize,
    prompt: *const u32,
    tokens: usize,
    output: *mut f32,
    capacity: usize,
) -> bool {
    if path.is_null()
        || index.is_null()
        || audio.is_null()
        || prompt.is_null()
        || output.is_null()
        || !(1..=32768).contains(&path_len)
        || !(1..=131072).contains(&index_len)
        || !(320..=960000).contains(&samples)
        || !(1..=4096).contains(&tokens)
        || capacity == 0
        || capacity > 2048 * LABELS
    {
        return false;
    }
    std::panic::catch_unwind(|| {
        let path = OsString::from_wide(slice::from_raw_parts(path, path_len));
        let index = std::str::from_utf8(slice::from_raw_parts(index, index_len)).unwrap();
        let weights = Weights::open(&path, index);
        let pcm = slice::from_raw_parts(audio, samples);
        let ids = slice::from_raw_parts(prompt, tokens)
            .iter()
            .map(|&id| id as usize)
            .collect::<Vec<_>>();
        if ids.iter().filter(|&&id| id == TS).count() * LABELS != capacity {
            return false;
        }
        let encoded = encode(&weights, pcm);
        let logits = classify(&weights, &encoded, &ids);
        if logits.len() != capacity || !logits.iter().all(|v| v.is_finite()) {
            return false;
        }
        slice::from_raw_parts_mut(output, capacity).copy_from_slice(&logits);
        true
    })
    .unwrap_or(false)
}
