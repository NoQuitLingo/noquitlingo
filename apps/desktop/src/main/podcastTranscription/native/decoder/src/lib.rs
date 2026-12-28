mod pcm;
#[cfg(test)]
mod tests;

use std::{fs::File, panic::catch_unwind, path::Path, slice};
use symphonia::core::{
    codecs::{audio::AudioDecoderOptions, registry::CodecRegistry},
    formats::{TrackType, probe::Hint},
    io::{MediaSource, MediaSourceStream},
};
use symphonia::default::{get_probe, register_enabled_codecs};
use symphonia_opus::OpusDecoder;

const RATE: usize = 16_000;
const MAX_SECONDS: usize = 2 * 60 * 60;

type Emit = extern "C" fn(*const f32, usize) -> bool;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

/// Decode a local file into synchronous blocks of mono 16 kHz float samples.
/// On false, discard any blocks already received.
///
/// # Safety
/// `path` must point to `path_len` readable UTF-16 code units. `emit` must be
/// callable for the duration of this call and not retain its sample pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn podcast_decode(
    path: *const u16,
    path_len: usize,
    emit: Option<Emit>,
) -> bool {
    let Some(emit) = emit else { return false };
    if path.is_null() || !(1..=32_767).contains(&path_len) {
        return false;
    }
    catch_unwind(|| {
        let units = unsafe { slice::from_raw_parts(path, path_len) };
        let Ok(name) = String::from_utf16(units) else {
            return false;
        };
        let path = Path::new(&name);
        if !path.is_absolute()
            || name.starts_with("//")
            || name.starts_with(r"\\")
            || !path.is_file()
        {
            return false;
        }
        let Ok(file) = File::open(path) else {
            return false;
        };
        file.metadata().is_ok_and(|m| m.is_file())
            && decode(file, |samples| emit(samples.as_ptr(), samples.len())).is_ok()
    })
    .unwrap_or(false)
}

fn decode(source: impl MediaSource + 'static, emit: impl FnMut(&[f32]) -> bool) -> Result<()> {
    let stream = MediaSourceStream::new(Box::new(source), Default::default());
    let mut format =
        get_probe().probe(&Hint::new(), stream, Default::default(), Default::default())?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or("missing audio")?;
    let id = track.id;
    let time_base = track.time_base.ok_or("missing time base")?;
    let params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .ok_or("missing audio codec")?;
    let mut codecs = CodecRegistry::new();
    register_enabled_codecs(&mut codecs);
    codecs.register_audio_decoder::<OpusDecoder>();
    let mut decoder =
        codecs.make_audio_decoder(params, &AudioDecoderOptions::default().verify(true))?;
    let rate = params.sample_rate.ok_or("missing sample rate")?;
    let mut pcm = pcm::Pcm::new(rate as usize, emit)?;
    let mut samples = Vec::<f32>::new();
    while let Some(packet) = format.next_packet()? {
        if packet.track_id != id {
            continue;
        }
        if packet.data.is_empty() {
            return Err("empty packet".into());
        }
        let audio = decoder.decode(&packet)?;
        let channels = audio.spec().channels().count();
        if audio.spec().rate() != rate || !(1..=8).contains(&channels) || audio.frames() > 65_536 {
            return Err("invalid audio packet".into());
        }
        audio.copy_to_vec_interleaved(&mut samples);
        let seconds = time_base
            .calc_time(packet.pts)
            .ok_or("invalid timestamp")?
            .as_secs_f64();
        pcm.push(&samples, channels, seconds)?;
    }
    if decoder.finalize().verify_ok == Some(false) {
        return Err("invalid audio checksum".into());
    }
    pcm.finish()
}
