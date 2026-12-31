//! Version 1 of the private pipe protocol. Electron sends the original compressed
//! image with a u32 LE length. One flushed JSON line completes one page.

mod engine;
mod page;

use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, RgbImage};
use page::Page;
use std::{
    cell::LazyCell,
    env,
    io::{self, Cursor, Read, Write},
    process::ExitCode,
};

const MAX_INPUT_BYTES: usize = 50 * 1024 * 1024;
const MAX_PIXELS: u64 = 40_000_000;
const MAX_REPLY_BYTES: usize = 4 * 1024 * 1024;

// Only fixed codes cross the pipe. Paths, native errors and page contents must
// never enter logs, including when native code panics.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Failure {
    InvalidFrame,
    InvalidImage,
    ModelLoadFailed,
    InferenceFailed,
    ResultTooLarge,
}

fn decode(bytes: &[u8]) -> Option<RgbImage> {
    let format = image::guess_format(bytes).ok()?;
    if !matches!(
        format,
        ImageFormat::Jpeg
            | ImageFormat::Png
            | ImageFormat::WebP
            | ImageFormat::Gif
            | ImageFormat::Bmp
    ) {
        return None;
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(65_535);
    limits.max_image_height = Some(65_535);
    limits.max_alloc = Some(8 * MAX_PIXELS);
    reader.limits(limits);
    let decoder = reader.into_decoder().ok()?;
    let (width, height) = decoder.dimensions();
    if !(1..=MAX_PIXELS).contains(&(u64::from(width) * u64::from(height))) {
        return None;
    }
    // Preserve the original raster. No orientation, crop, or display scaling.
    Some(DynamicImage::from_decoder(decoder).ok()?.into_rgb8())
}

fn respond(out: &mut impl Write, result: Result<Page, Failure>) -> io::Result<()> {
    let bytes = match result {
        Ok(page) => serde_json::to_vec(&page)?,
        Err(error) => serde_json::to_vec(&serde_json::json!({ "error": error }))?,
    };
    if bytes.len() >= MAX_REPLY_BYTES {
        writeln!(out, r#"{{"error":"result_too_large"}}"#)?;
    } else {
        out.write_all(&bytes)?;
        out.write_all(b"\n")?;
    }
    out.flush()
}

fn serve(
    mut input: impl Read,
    mut output: impl Write,
    mut scan: impl FnMut(RgbImage) -> Result<Page, Failure>,
) -> io::Result<()> {
    let mut header = [0; 4];
    while input.read(&mut header[..1])? != 0 {
        if input.read_exact(&mut header[1..]).is_err() {
            return respond(&mut output, Err(Failure::InvalidFrame));
        }
        let size = u32::from_le_bytes(header) as usize;
        if size == 0 || size > MAX_INPUT_BYTES {
            // A framing error cannot safely be resynchronized on the next page.
            return respond(&mut output, Err(Failure::InvalidFrame));
        }
        let mut bytes = vec![0; size];
        if input.read_exact(&mut bytes).is_err() {
            return respond(&mut output, Err(Failure::InvalidFrame));
        }
        let image = decode(&bytes);
        drop(bytes);
        let result = image.ok_or(Failure::InvalidImage).and_then(&mut scan);
        respond(&mut output, result)?;
    }
    Ok(())
}

fn main() -> ExitCode {
    std::panic::set_hook(Box::new(|_| {}));
    let args: Vec<_> = env::args_os().skip(1).collect();
    match args.as_slice() {
        [flag] if flag == "--version" => {
            println!("comic-ocr {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        [vl, layout] => {
            let parser = LazyCell::new(|| engine::load(vl.as_ref(), layout.as_ref()));
            let run = serve(io::stdin().lock(), io::stdout().lock(), |image| {
                let parser = parser.as_ref().map_err(|_| Failure::ModelLoadFailed)?;
                engine::scan(parser, &image)
            });
            if run.is_ok() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        _ => ExitCode::from(2),
    }
}

#[cfg(test)]
mod tests;
