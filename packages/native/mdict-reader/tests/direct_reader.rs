use std::fs::{self, File};
use std::io::{Seek, SeekFrom};
use std::sync::Arc;

use lumoralingo_mdict_reader::{Dictionary, Resources, SourceControl, reader_options};
use mdictlib::{MddBuilder, MdxBuilder, MdxFile, WriteCompression, WriteEncoding, WriteOptions};
use tempfile::TempDir;

fn mdx_fixture(
    dir: &TempDir,
    encoding: WriteEncoding,
    compression: WriteCompression,
) -> std::path::PathBuf {
    let mut b = MdxBuilder::with_options(
        WriteOptions::new()
            .with_encoding(encoding)
            .with_compression(compression),
    );
    for (key, text) in [
        ("A", "capital A"),
        ("a", "small a"),
        ("US", "United States"),
        ("us", "pronoun"),
        ("apple", "<b>fruit</b>"),
        ("dup", "first"),
        ("dup", "second"),
        ("redirect", "@@@LINK=apple\r\n"),
        ("cycle1", "@@@LINK=cycle2"),
        ("cycle2", "@@@LINK=cycle1"),
        ("missing-link", "@@@LINK=not present"),
    ] {
        b.add_entry(key, text).unwrap();
    }
    let path = dir.path().join("fixture.mdx");
    b.finish(File::create(&path).unwrap()).unwrap();
    path
}
fn open(path: &std::path::Path, control: Arc<SourceControl>) -> Dictionary {
    Dictionary::from_file(
        File::open(path).unwrap(),
        fs::metadata(path).unwrap().len(),
        control,
    )
    .unwrap()
}
fn document(reader: &Dictionary, query: &str) -> String {
    let p = reader.lookup(query, 0, 8).unwrap();
    reader
        .load_document(p.documents[0].ordinal.parse().unwrap())
        .unwrap()
        .text
}

#[test]
fn synthetic_wire_v2_raw_zlib_utf8_utf16_exact_duplicates_redirects_and_no_copy() {
    for encoding in [WriteEncoding::Utf8, WriteEncoding::Utf16Le] {
        for compression in [WriteCompression::None, WriteCompression::Zlib] {
            let dir = tempfile::tempdir().unwrap();
            let path = mdx_fixture(&dir, encoding, compression);
            let original = fs::read(&path).unwrap();
            let control = Arc::new(SourceControl::default());
            let reader = open(&path, control.clone());
            assert_eq!(
                reader.io().record_reads,
                0,
                "opening cannot read definitions"
            );
            for (query, expected) in [
                ("A", "capital A"),
                ("a", "small a"),
                ("US", "United States"),
                ("us", "pronoun"),
            ] {
                assert_eq!(document(&reader, query), expected);
            }
            let p = reader.lookup("dup", 0, 1).unwrap();
            assert_eq!(p.total, 2);
            assert_eq!(p.next_offset, Some(1));
            assert_eq!(document(&reader, "dup"), "first");
            let p2 = reader.lookup("dup", 1, 1).unwrap();
            assert_eq!(
                reader
                    .load_document(p2.documents[0].ordinal.parse().unwrap())
                    .unwrap()
                    .text,
                "second"
            );
            assert_ne!(p.documents[0].ordinal, p2.documents[0].ordinal);
            assert_eq!(document(&reader, " APPLE "), "<b>fruit</b>");
            assert_eq!(
                reader.lookup("a definite miss", 0, 8).unwrap().status,
                "not-found"
            );
            assert_eq!(document(&reader, "redirect"), "<b>fruit</b>");
            let cyclic = reader.lookup("cycle1", 0, 1).unwrap().documents[0]
                .ordinal
                .parse()
                .unwrap();
            assert_eq!(
                reader.load_document(cyclic).unwrap_err().code,
                "redirect-cycle"
            );
            let absent = reader.lookup("missing-link", 0, 1).unwrap().documents[0]
                .ordinal
                .parse()
                .unwrap();
            assert_eq!(
                reader.load_document(absent).unwrap_err().code,
                "redirect-missing"
            );
            assert_eq!(fs::read(&path).unwrap(), original);
            assert_eq!(
                fs::read_dir(dir.path()).unwrap().count(),
                1,
                "no copy or index writes"
            );
            assert!(
                reader.memory().unwrap().peak
                    <= reader_options(false).limits().working_memory_bytes()
            );
        }
    }
}

#[test]
fn owned_file_releases_only_its_handle_and_unix_preserves_shared_offset() {
    let dir = tempfile::tempdir().unwrap();
    let path = mdx_fixture(&dir, WriteEncoding::Utf8, WriteCompression::Zlib);
    let mut original = File::open(&path).unwrap();
    original.seek(SeekFrom::Start(7)).unwrap();
    {
        let reader = Dictionary::from_file(
            original.try_clone().unwrap(),
            original.metadata().unwrap().len(),
            Arc::default(),
        )
        .unwrap();
        assert_eq!(document(&reader, "apple"), "<b>fruit</b>");
        // Windows seek_read updates the shared cursor; its owner serializes access.
        // Android/Unix promises pread semantics for borrowed descriptor duplicates.
        #[cfg(unix)]
        assert_eq!(original.stream_position().unwrap(), 7);
    }
    assert_eq!(
        original.metadata().unwrap().len(),
        fs::metadata(path).unwrap().len()
    );
    #[cfg(unix)]
    assert_eq!(original.stream_position().unwrap(), 7);
}

#[test]
fn cancellation_also_blocks_warm_cached_reads() {
    let dir = tempfile::tempdir().unwrap();
    let path = mdx_fixture(&dir, WriteEncoding::Utf8, WriteCompression::Zlib);
    let control = Arc::new(SourceControl::default());
    let reader = open(&path, control.clone());
    document(&reader, "apple");
    let reads = reader.io().reads;
    control.cancel();
    assert_eq!(reader.lookup("apple", 0, 1).unwrap_err().code, "cancelled");
    assert_eq!(reader.load_document(0).unwrap_err().code, "cancelled");
    assert_eq!(reader.io().reads, reads);
    assert!(
        Dictionary::from_file(
            File::open(&path).unwrap(),
            fs::metadata(path).unwrap().len(),
            control
        )
        .is_err()
    );
}

#[test]
fn cancellation_interrupts_cold_key_preparation() {
    let dir = tempfile::tempdir().unwrap();
    let mut b = MdxBuilder::with_options(WriteOptions::new().with_key_block_target_bytes(256));
    for i in 0..20_000 {
        b.add_entry(&format!("term-{i:05}"), "entry").unwrap();
    }
    let path = dir.path().join("many.mdx");
    b.finish(File::create(&path).unwrap()).unwrap();
    let control = Arc::new(SourceControl::default());
    let reader = open(&path, control.clone());
    let first_reads = reader.io().reads;
    let c = control.clone();
    let trigger = std::thread::spawn(move || {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while c.stats().reads < first_reads + 3 && std::time::Instant::now() < deadline {
            std::thread::yield_now();
        }
        c.cancel();
    });
    assert_eq!(
        reader.lookup("term-19999", 0, 1).unwrap_err().code,
        "cancelled"
    );
    trigger.join().unwrap();
    assert_eq!(reader.io().record_reads, 0);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn malformed_and_checksum_failures_are_errors_not_misses() {
    let dir = tempfile::tempdir().unwrap();
    let path = mdx_fixture(&dir, WriteEncoding::Utf8, WriteCompression::Zlib);
    let bytes = fs::read(&path).unwrap();
    let header_len = u32::from_be_bytes(bytes[..4].try_into().unwrap()) as usize;
    let mut corrupt = bytes.clone();
    corrupt[4 + header_len] ^= 1;
    fs::write(&path, &corrupt).unwrap();
    let err = Dictionary::from_file(
        File::open(&path).unwrap(),
        corrupt.len() as u64,
        Arc::default(),
    )
    .err()
    .unwrap();
    assert_eq!(err.code, "invalid-dictionary");
    corrupt = bytes.clone();
    *corrupt.last_mut().unwrap() ^= 1;
    fs::write(&path, &corrupt).unwrap();
    let reader = open(&path, Arc::default());
    let p = reader.lookup("apple", 0, 1).unwrap();
    assert_eq!(p.status, "found");
    assert_eq!(
        reader
            .load_document(p.documents[0].ordinal.parse().unwrap())
            .unwrap_err()
            .code,
        "invalid-dictionary"
    );
    fs::write(&path, &bytes[..bytes.len() / 2]).unwrap();
    assert!(
        Dictionary::from_file(
            File::open(&path).unwrap(),
            fs::metadata(&path).unwrap().len(),
            Arc::default()
        )
        .is_err()
    );
    // Hostile declarations fail before attempting a corresponding allocation/read.
    fs::write(&path, [0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]).unwrap();
    let c = Arc::new(SourceControl::default());
    assert_eq!(
        Dictionary::from_file(File::open(&path).unwrap(), 8, c.clone())
            .err()
            .unwrap()
            .code,
        "limit-exceeded"
    );
    assert_eq!(c.stats().largest_read, 4);
}

#[test]
fn mismatched_length_and_small_locator_limit_are_explicit() {
    let dir = tempfile::tempdir().unwrap();
    let path = mdx_fixture(&dir, WriteEncoding::Utf8, WriteCompression::Zlib);
    assert_eq!(
        Dictionary::from_file(File::open(&path).unwrap(), 1, Arc::default())
            .err()
            .unwrap()
            .code,
        "unsupported"
    );
    let options = reader_options(false).with_limits(
        reader_options(false)
            .limits()
            .clone()
            .with_locator_entries(2),
    );
    let c = Arc::new(SourceControl::default());
    let reader = MdxFile::from_owned_file(
        File::open(&path).unwrap(),
        fs::metadata(path).unwrap().len(),
        &options,
        c.clone(),
    )
    .unwrap();
    let reads = c.stats().reads;
    assert!(matches!(
        reader.locate_page("apple", 0, 1),
        Err(mdictlib::Error::LimitExceeded {
            limit: "locator_entries",
            ..
        })
    ));
    assert_eq!(c.stats().reads, reads);
    assert_eq!(c.stats().record_reads, 0);
}

#[test]
fn mdd_resources_are_lazy_source_bound_and_unique() {
    let dir = tempfile::tempdir().unwrap();
    let mut builder = MddBuilder::new();
    builder
        .add_resource("\\img\\Apple.png", b"one image")
        .unwrap();
    builder
        .add_resource("\\audio\\apple.mp3", b"one audio")
        .unwrap();
    let path = dir.path().join("fixture.mdd");
    builder.finish(File::create(&path).unwrap()).unwrap();
    let original = fs::read(&path).unwrap();
    let c = Arc::new(SourceControl::default());
    let r =
        Resources::from_file(File::open(&path).unwrap(), original.len() as u64, c.clone()).unwrap();
    assert_eq!(r.io().record_reads, 0);
    assert_eq!(r.read("img/Apple.png").unwrap().unwrap(), b"one image");
    assert_eq!(r.read("audio/apple.mp3").unwrap().unwrap(), b"one audio");
    // Header-normalized fallback is allowed only when the candidate is unique.
    assert_eq!(r.read("img/apple.png").unwrap().unwrap(), b"one image");
    assert!(r.read("../fixture.mdx").is_err());
    assert_eq!(fs::read(path).unwrap(), original);
    assert!(r.memory().unwrap().peak <= reader_options(true).limits().working_memory_bytes());
}

// Independent small v2 fixture writer, not the engine's writer. Exercises LZO
// key/record blocks with zlib key-info; all content is authored in this test.
fn adler(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for byte in bytes {
        a = (a + *byte as u32) % 65521;
        b = (b + a) % 65521;
    }
    b << 16 | a
}
fn block(bytes: &[u8], lzo: bool) -> Vec<u8> {
    let mut out = if lzo {
        vec![1, 0, 0, 0]
    } else {
        vec![2, 0, 0, 0]
    };
    out.extend(adler(bytes).to_be_bytes());
    out.extend(if lzo {
        lzokay::compress::compress(bytes).unwrap()
    } else {
        miniz_oxide::deflate::compress_to_vec_zlib(bytes, 6)
    });
    out
}
fn independent_lzo_fixture(resource: bool) -> Vec<u8> {
    let key = if resource {
        "\\img\\apple.png"
    } else {
        "apple"
    };
    let key_bytes: Vec<u8> = if resource {
        key.encode_utf16().flat_map(u16::to_le_bytes).collect()
    } else {
        key.as_bytes().to_vec()
    };
    let body = if resource {
        b"image payload".as_slice()
    } else {
        b"<b>fruit</b>\0".as_slice()
    };
    let encoding = if resource { "UTF-16" } else { "UTF-8" };
    let tag = if resource {
        "Library_Data"
    } else {
        "Dictionary"
    };
    let xml = format!(
        "<{tag} GeneratedByEngineVersion=\"2.0\" Encoding=\"{encoding}\" Encrypted=\"No\"></{tag}>\0"
    );
    let header: Vec<u8> = xml.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let terminator = if resource { vec![0, 0] } else { vec![0] };
    let mut keys = vec![0u8; 8];
    keys.extend(&key_bytes);
    keys.extend(&terminator);
    let key_block = block(&keys, true);
    let mut key_info = 1u64.to_be_bytes().to_vec();
    for _ in 0..2 {
        key_info.extend((key.len() as u16).to_be_bytes());
        key_info.extend(&key_bytes);
        key_info.extend(&terminator);
    }
    key_info.extend((key_block.len() as u64).to_be_bytes());
    key_info.extend((keys.len() as u64).to_be_bytes());
    let key_info_block = block(&key_info, false);
    let meta: Vec<u8> = [
        1,
        1,
        key_info.len() as u64,
        key_info_block.len() as u64,
        key_block.len() as u64,
    ]
    .into_iter()
    .flat_map(u64::to_be_bytes)
    .collect();
    let record_block = block(body, true);
    let mut out = (header.len() as u32).to_be_bytes().to_vec();
    out.extend(&header);
    out.extend(adler(&header).to_le_bytes());
    out.extend(&meta);
    out.extend(adler(&meta).to_be_bytes());
    out.extend(key_info_block);
    out.extend(key_block);
    for n in [
        1,
        1,
        16,
        record_block.len() as u64,
        record_block.len() as u64,
        body.len() as u64,
    ] {
        out.extend(n.to_be_bytes());
    }
    out.extend(record_block);
    out
}
#[test]
fn independent_lzo_mdx_mdd_fixture_parity() {
    let dir = tempfile::tempdir().unwrap();
    for resource in [false, true] {
        let bytes = independent_lzo_fixture(resource);
        let path = dir
            .path()
            .join(if resource { "lzo.mdd" } else { "lzo.mdx" });
        fs::write(&path, &bytes).unwrap();
        if resource {
            let r = Resources::from_file(
                File::open(path).unwrap(),
                bytes.len() as u64,
                Arc::default(),
            )
            .unwrap();
            assert_eq!(r.read("img/apple.png").unwrap().unwrap(), b"image payload");
        } else {
            assert_eq!(
                document(&open(&path, Arc::default()), "apple"),
                "<b>fruit</b>"
            );
        }
    }
}
