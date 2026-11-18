//! Redistributable synthetic test corpus. No licensed dictionary content.
use mdictlib::{MddBuilder, MdxBuilder};
use std::{fs::File, io::Write, path::PathBuf};
fn main() {
    let root = PathBuf::from(
        std::env::args()
            .nth(1)
            .expect("existing test output directory"),
    );
    assert!(root.is_dir());
    // Optional synthetic publisher page for native runtime integration tests.
    let publisher = std::env::args()
        .nth(2)
        .map(|path| std::fs::read_to_string(path).unwrap());
    let mut d = MdxBuilder::new();
    for (key, body) in [
        ("A", "<p>Capital letter A</p>"),
        ("a", "<p>Small letter a</p>"),
        ("US", "<p>United States</p>"),
        ("us", "<p>Pronoun us</p>"),
        (
            "apple",
            "<link rel=stylesheet href=example.css><h2>Apple</h2><p>Authored fruit fixture.</p><img src=img/test.gif><a href=sound://audio/test.wav>Local audio</a><a href=entry://US>US</a>",
        ),
        (
            "unseen",
            "<p>Unseen offline fixture</p><img src=img/test.gif>",
        ),
        ("dup", "<p>First record</p>"),
        ("dup", "<p>Second record</p>"),
        ("redirect", "@@@LINK=US"),
    ] {
        d.add_entry(
            key,
            if key == "apple" {
                publisher.as_deref().unwrap_or(body)
            } else {
                body
            },
        )
        .unwrap();
    }
    d.finish(
        File::options()
            .create_new(true)
            .write(true)
            .open(root.join("example.mdx"))
            .unwrap(),
    )
    .unwrap();
    let mut resources = MddBuilder::new();
    let gif = b"GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00\x21\xf9\x04\x01\x00\x00\x00\x00\x2c\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02\x44\x01\x00\x3b";
    resources.add_resource("\\img\\test.gif", gif).unwrap();
    let samples = 8000u32;
    let mut wav = Vec::from(b"RIFF".as_slice());
    wav.extend((36 + samples * 2).to_le_bytes());
    wav.extend(b"WAVEfmt ");
    wav.extend(16u32.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(1u16.to_le_bytes());
    wav.extend(8000u32.to_le_bytes());
    wav.extend(16000u32.to_le_bytes());
    wav.extend(2u16.to_le_bytes());
    wav.extend(16u16.to_le_bytes());
    wav.extend(b"data");
    wav.extend((samples * 2).to_le_bytes());
    for i in 0..samples {
        let value = ((i as f32 * 440.0 * std::f32::consts::TAU / 8000.0).sin() * 1000.0) as i16;
        wav.extend(value.to_le_bytes());
    }
    resources.add_resource("\\audio\\test.wav", &wav).unwrap();
    resources
        .add_resource(
            "\\audio\\test.spx",
            include_bytes!("../../tests/fixtures/tone-32k-stereo.spx"),
        )
        .unwrap();
    resources
        .finish(
            File::options()
                .create_new(true)
                .write(true)
                .open(root.join("example.mdd"))
                .unwrap(),
        )
        .unwrap();
    File::options()
        .create_new(true)
        .write(true)
        .open(root.join("example.css"))
        .unwrap()
        .write_all(b"p{line-height:1.5}h2{color:#993333}img{max-width:100%}")
        .unwrap();
}
