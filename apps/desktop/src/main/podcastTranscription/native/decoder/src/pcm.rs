use super::{MAX_SECONDS, RATE, Result};
use rubato::{
    Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction,
};

// One second at a time, independent of codec packet boundaries. Keep the same
// filter state across the whole file so packet boundaries never add silence.
pub(super) struct Pcm<F> {
    rate: usize,
    frames: usize,
    sent: usize,
    mono: Vec<f32>,
    filter: Option<SincFixedIn<f32>>,
    output: Vec<f32>,
    emit: F,
}

impl<F: FnMut(&[f32]) -> bool> Pcm<F> {
    pub(super) fn new(rate: usize, emit: F) -> Result<Self> {
        if !(8_000..=192_000).contains(&rate) {
            return Err("unsupported sample rate".into());
        }
        let filter = if rate == RATE {
            None
        } else {
            let params = SincInterpolationParameters {
                sinc_len: 256 * rate.div_ceil(48_000),
                f_cutoff: 0.92,
                oversampling_factor: 128,
                interpolation: SincInterpolationType::Linear,
                window: WindowFunction::BlackmanHarris,
            };
            Some(SincFixedIn::new(
                RATE as f64 / rate as f64,
                1.,
                params,
                rate,
                1,
            )?)
        };
        let capacity = filter.as_ref().map_or(0, Resampler::output_frames_max);
        Ok(Self {
            rate,
            frames: 0,
            sent: 0,
            mono: Vec::with_capacity(rate),
            filter,
            output: vec![0.; capacity],
            emit,
        })
    }

    pub(super) fn push(&mut self, samples: &[f32], channels: usize, seconds: f64) -> Result<()> {
        if (seconds - self.frames as f64 / self.rate as f64).abs() > 0.1 {
            return Err("discontinuous timestamps".into());
        }
        self.frames += samples.len() / channels;
        if self.frames > MAX_SECONDS * self.rate {
            return Err("audio too long".into());
        }
        for frame in samples.chunks_exact(channels) {
            let sample = frame.iter().sum::<f32>() / channels as f32;
            if !sample.is_finite() {
                return Err("invalid PCM".into());
            }
            self.mono.push(sample);
            if self.mono.len() == self.rate {
                self.flush()?;
            }
        }
        Ok(())
    }

    fn target(&self) -> usize {
        (self.frames * RATE + self.rate / 2) / self.rate
    }

    fn flush(&mut self) -> Result<()> {
        let remaining = self.target() - self.sent;
        let samples = if let Some(filter) = &mut self.filter {
            self.mono.resize(self.rate, 0.);
            let (_, n) =
                filter.process_into_buffer(&[&self.mono], &mut [&mut self.output], None)?;
            &self.output[..n]
        } else {
            self.mono.as_slice()
        };
        let chunk = &samples[..remaining.min(samples.len())];
        if chunk.is_empty() || !chunk.iter().all(|s| s.is_finite()) || !(self.emit)(chunk) {
            return Err("invalid or rejected PCM".into());
        }
        self.sent += chunk.len();
        self.mono.clear();
        Ok(())
    }

    pub(super) fn finish(mut self) -> Result<()> {
        if self.target() == 0 {
            return Err("empty audio".into());
        }
        // SincFixedIn 0.16 returns a shorter first block, not leading zeros.
        // Drain its lookahead with zeros, keeping only the real input duration.
        while self.sent < self.target() {
            self.flush()?;
        }
        Ok(())
    }
}
