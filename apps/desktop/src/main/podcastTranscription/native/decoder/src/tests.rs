use super::*;
use std::io::Cursor;
use std::sync::atomic::{AtomicUsize, Ordering};

fn stereo_wav(rate: u32, frames: &[[f32; 2]]) -> Cursor<Vec<u8>> {
    let size = (frames.len() * 8) as u32;
    let mut bytes = b"RIFF".to_vec();
    bytes.extend((36 + size).to_le_bytes());
    bytes.extend(b"WAVEfmt \x10\0\0\0\x03\0\x02\0");
    bytes.extend(rate.to_le_bytes());
    bytes.extend((rate * 8).to_le_bytes());
    bytes.extend(b"\x08\0\x20\0data");
    bytes.extend(size.to_le_bytes());
    bytes.extend(frames.iter().flatten().flat_map(|s| s.to_le_bytes()));
    Cursor::new(bytes)
}

#[test]
fn gapless_mp3_through_counted_utf16_abi() {
    static COUNT: AtomicUsize = AtomicUsize::new(0);
    extern "C" fn count(samples: *const f32, n: usize) -> bool {
        COUNT.fetch_add(n, Ordering::Relaxed);
        !samples.is_null() && n > 0
    }
    let path: Vec<_> = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../../../../web/src/features/desktop-onboarding/artwork/rainy-morning.mp3"
    )
    .encode_utf16()
    .collect();
    assert!(unsafe { podcast_decode(path.as_ptr(), path.len(), Some(count)) });
    assert_eq!(COUNT.load(Ordering::Relaxed), 33 * RATE);
}

#[test]
fn downmix_and_resample_preserves_position_and_flushes_the_tail() {
    let mut stereo = vec![[0.75, -0.25]; 96_000];
    stereo[48_000..].fill([-0.25, -0.75]);
    let mut mono = Vec::new();
    decode(stereo_wav(48_000, &stereo), |block| {
        mono.extend_from_slice(block);
        true
    })
    .unwrap();
    assert_eq!(mono.len(), 32_000);
    assert!((mono[15_990] - 0.25).abs() < 0.01);
    assert!((mono[16_010] + 0.5).abs() < 0.01);
    assert!((mono[31_990] + 0.5).abs() < 0.01);
}

#[test]
fn callback_rejection_stops_decoding() {
    let mut calls = 0;
    let source = stereo_wav(16_000, &vec![[0., 0.]; 32_001]);
    assert!(
        decode(source, |_| {
            calls += 1;
            false
        })
        .is_err()
    );
    assert_eq!(calls, 1);
}

#[test]
fn rejects_empty_malformed_and_nonfinite_audio() {
    for input in [
        Cursor::new(b"not an audio file".to_vec()),
        stereo_wav(16_000, &[]),
        stereo_wav(16_000, &[[f32::NAN, 0.]]),
    ] {
        assert!(decode(input, |_| true).is_err());
    }
}

#[test]
fn rejects_discontinuous_timestamps() {
    let mut stream = pcm::Pcm::new(16_000, |_| true).unwrap();
    stream.push(&[0.; 1_600], 1, 0.).unwrap();
    assert!(stream.push(&[0.], 1, 0.201).is_err());
}
