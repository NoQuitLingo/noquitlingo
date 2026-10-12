//! On-demand Ogg/Speex pronunciation decoding. Originals stay untouched.
//! libspeex owns codec state; the Ogg crate verifies pages/checksums. No network,
//! player, archive extraction, or publisher-controlled filesystem paths here.
use std::{ffi::c_void, io::Cursor, ptr::NonNull};

use crate::{MAX_RESOURCE_BYTES, Result, SourceControl, error};

const MAX_SECONDS: usize = 30;
const MAX_PACKET_BYTES: usize = 64 * 1024;

unsafe extern "C" {
    fn dictionary_speex_create(
        mode: i32,
        version: i32,
        channels: i32,
        frame: *mut i32,
        lookahead: *mut i32,
    ) -> *mut c_void;
    fn dictionary_speex_destroy(decoder: *mut c_void);
    fn dictionary_speex_packet(
        decoder: *mut c_void,
        bytes: *const u8,
        length: i32,
        frames: i32,
        out: *mut i16,
    ) -> i32;
}
struct Decoder(NonNull<c_void>);
impl Drop for Decoder {
    fn drop(&mut self) {
        // SAFETY: this is the unique state returned by create; it never escapes.
        unsafe { dictionary_speex_destroy(self.0.as_ptr()) }
    }
}
fn invalid() -> crate::ReaderError {
    error(
        "unsupported",
        "invalid or unsupported Ogg/Speex pronunciation",
    )
}

pub fn decode_speex(bytes: &[u8], control: &SourceControl) -> Result<Vec<u8>> {
    control.checkpoint()?;
    if bytes.len() > MAX_RESOURCE_BYTES {
        return Err(error("limit-exceeded", "encoded audio budget"));
    }
    if !bytes.starts_with(b"OggS") {
        return Err(invalid());
    }
    let mut reader = ogg::PacketReader::new(Cursor::new(bytes));
    let header = reader.read_packet_expected().map_err(|_| invalid())?;
    let h = &header.data;
    if !header.first_in_stream()
        || h.len() < 80
        || h.len() > MAX_PACKET_BYTES
        || !h.starts_with(b"Speex   ")
    {
        return Err(invalid());
    }
    let field = |i: usize| u32::from_le_bytes(h[i..i + 4].try_into().unwrap());
    let (rate, mode, version, channels, declared_frame, frames, extra) = (
        field(36),
        field(40),
        field(44),
        field(48),
        field(56),
        field(64).max(1),
        field(68),
    );
    if field(28) > 1
        || field(32) < 80
        || field(32) as usize > h.len()
        || mode > 2
        || rate != 8000 << mode
        || !(1..=2).contains(&channels)
        || frames > 64
        || extra > 8
    {
        return Err(invalid());
    }
    let mut frame = 0;
    let mut lookahead = 0;
    // SAFETY: bounded enum-like values; writable scalar outputs; no borrowed
    // input is retained. C validates the codec bitstream version too.
    let decoder = Decoder(
        NonNull::new(unsafe {
            dictionary_speex_create(
                mode as i32,
                version as i32,
                channels as i32,
                &mut frame,
                &mut lookahead,
            )
        })
        .ok_or_else(invalid)?,
    );
    if frame != (160 << mode)
        || declared_frame != frame as u32
        || !(0..=frame * 2).contains(&lookahead)
    {
        return Err(invalid());
    }
    let channels = channels as usize;
    let limit = rate as usize * MAX_SECONDS;
    let serial = header.stream_serial();
    // Comment and optional extra headers are not audio and never exposed/logged.
    for _ in 0..=extra {
        control.checkpoint()?;
        let p = reader.read_packet_expected().map_err(|_| invalid())?;
        if p.stream_serial() != serial
            || p.first_in_stream()
            || p.last_in_stream()
            || p.data.len() > MAX_PACKET_BYTES
        {
            return Err(invalid());
        }
    }
    let mut decoded = vec![0i16; frame as usize * frames as usize * channels];
    let mut page = Vec::<i16>::new();
    let mut wav = vec![0u8; 44];
    let mut previous_granule = 0u64;
    let mut raw_frames = 0usize;
    let mut output_frames = 0usize;
    let mut ended = false;
    while let Some(packet) = reader.read_packet().map_err(|_| invalid())? {
        control.checkpoint()?;
        if packet.stream_serial() != serial
            || packet.first_in_stream()
            || packet.data.is_empty()
            || packet.data.len() > MAX_PACKET_BYTES
        {
            return Err(invalid());
        }
        // SAFETY: packet length/frames are bounded; the output buffer has room
        // for every decoded interleaved frame, including stereo reconstruction.
        let count = unsafe {
            dictionary_speex_packet(
                decoder.0.as_ptr(),
                packet.data.as_ptr(),
                packet.data.len() as i32,
                frames as i32,
                decoded.as_mut_ptr(),
            )
        };
        if count <= 0 || count as usize * channels > decoded.len() {
            return Err(invalid());
        }
        raw_frames += count as usize;
        if raw_frames > limit + frame as usize * 64 {
            return Err(error("limit-exceeded", "audio duration budget"));
        }
        page.extend_from_slice(&decoded[..count as usize * channels]);
        if packet.last_in_page() {
            let granule = packet.absgp_page();
            let delta = granule
                .checked_sub(previous_granule)
                .filter(|v| *v <= (limit + frame as usize * 64) as u64)
                .ok_or_else(invalid)? as usize;
            let page_frames = page.len() / channels;
            // Speex's reference decoder uses page granule deltas to trim encoder
            // padding, adding decoder lookahead at EOS (and skipping it at BOS).
            let (start, end) = if packet.last_in_stream() {
                (0, page_frames.min(delta + lookahead as usize))
            } else if page_frames > delta {
                (
                    (page_frames - delta + lookahead as usize).min(page_frames),
                    page_frames,
                )
            } else {
                (0, page_frames)
            };
            output_frames += end - start;
            if output_frames > limit {
                return Err(error("limit-exceeded", "decoded audio budget"));
            }
            for sample in &page[start * channels..end * channels] {
                wav.extend_from_slice(&sample.to_le_bytes());
            }
            page.clear();
            previous_granule = granule;
        }
        if packet.last_in_stream() {
            ended = true;
            break;
        }
    }
    control.checkpoint()?;
    if !ended
        || !page.is_empty()
        || output_frames == 0
        || reader.read_packet().map_err(|_| invalid())?.is_some()
    {
        return Err(invalid());
    }
    let data_bytes = (wav.len() - 44) as u32;
    wav[..4].copy_from_slice(b"RIFF");
    wav[4..8].copy_from_slice(&(data_bytes + 36).to_le_bytes());
    wav[8..16].copy_from_slice(b"WAVEfmt ");
    wav[16..20].copy_from_slice(&16u32.to_le_bytes());
    wav[20..22].copy_from_slice(&1u16.to_le_bytes());
    wav[22..24].copy_from_slice(&(channels as u16).to_le_bytes());
    wav[24..28].copy_from_slice(&rate.to_le_bytes());
    wav[28..32].copy_from_slice(&(rate * channels as u32 * 2).to_le_bytes());
    wav[32..34].copy_from_slice(&(channels as u16 * 2).to_le_bytes());
    wav[34..36].copy_from_slice(&16u16.to_le_bytes());
    wav[36..40].copy_from_slice(b"data");
    wav[40..44].copy_from_slice(&data_bytes.to_le_bytes());
    Ok(wav)
}

#[cfg(test)]
mod tests {
    use super::*;
    const STEREO: &[u8] = include_bytes!("../tests/fixtures/tone-32k-stereo.spx");
    #[test]
    fn decodes_real_stereo_bitstream_to_bounded_pcm_wave() {
        let wav = decode_speex(STEREO, &SourceControl::default()).unwrap();
        assert_eq!(&wav[8..16], b"WAVEfmt ");
        assert_eq!(u16::from_le_bytes(wav[22..24].try_into().unwrap()), 2);
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 32000);
        assert!((10000..100000).contains(&wav.len()));
        assert!(wav[44..].iter().any(|b| *b != 0));
    }
    #[test]
    fn rejects_valid_ogg_with_excess_duration_or_invalid_speex_headers() {
        use ogg::PacketWriteEndInfo::{EndPage, EndStream};
        let mut input = ogg::PacketReader::new(Cursor::new(STEREO));
        let header = input.read_packet_expected().unwrap().data;
        let comments = input.read_packet_expected().unwrap().data;
        let packet = input.read_packet_expected().unwrap().data;
        let container = |header: Vec<u8>, repetitions: usize| {
            let mut writer = ogg::PacketWriter::new(Vec::new());
            writer.write_packet(header, 17, EndPage, 0).unwrap();
            writer
                .write_packet(comments.clone(), 17, EndPage, 0)
                .unwrap();
            for i in 0..repetitions {
                writer
                    .write_packet(
                        packet.clone(),
                        17,
                        if i + 1 == repetitions {
                            EndStream
                        } else {
                            EndPage
                        },
                        (i as u64 + 1) * 640,
                    )
                    .unwrap();
            }
            writer.into_inner()
        };
        let control = SourceControl::default();
        assert_eq!(
            decode_speex(&container(header.clone(), 1600), &control)
                .unwrap_err()
                .code,
            "limit-exceeded"
        );
        let mut invalid_header = header;
        invalid_header[48..52].copy_from_slice(&3u32.to_le_bytes());
        assert_eq!(
            decode_speex(&container(invalid_header, 1), &control)
                .unwrap_err()
                .code,
            "unsupported"
        );
    }
    #[test]
    fn rejects_corrupt_truncated_oversized_and_cancelled_audio() {
        let control = SourceControl::default();
        for bytes in [&b"not speex"[..], &STEREO[..STEREO.len() - 8]] {
            assert_eq!(
                decode_speex(bytes, &control).unwrap_err().code,
                "unsupported"
            );
        }
        let mut damaged = STEREO.to_vec();
        let last = damaged.len() - 1;
        damaged[last] ^= 1;
        assert_eq!(
            decode_speex(&damaged, &control).unwrap_err().code,
            "unsupported"
        );
        assert_eq!(
            decode_speex(&vec![0; MAX_RESOURCE_BYTES + 1], &control)
                .unwrap_err()
                .code,
            "limit-exceeded"
        );
        control.cancel();
        assert_eq!(
            decode_speex(STEREO, &control).unwrap_err().code,
            "cancelled"
        );
    }
}
