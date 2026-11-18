use lumoralingo_mdict_reader::{Dictionary, SourceControl};
use mdictlib::MdxBuilder;
use std::{
    fs::{self, File},
    sync::Arc,
};

fn fixture(path: &std::path::Path) {
    let mut builder = MdxBuilder::new();
    for (key, text) in [
        ("A", "capital"),
        ("a", "small"),
        ("US", "country"),
        ("us", "pronoun"),
        ("dup", "one"),
        ("dup", "two"),
        ("link", "@@@LINK=US"),
    ] {
        builder.add_entry(key, text).unwrap();
    }
    builder.finish(File::create(path).unwrap()).unwrap();
}
fn open(path: &std::path::Path, control: Arc<SourceControl>) -> Dictionary {
    Dictionary::from_file(
        File::open(path).unwrap(),
        fs::metadata(path).unwrap().len(),
        control,
    )
    .unwrap()
}
#[test]
fn upstream_index_is_atomic_lazy_bounded_and_preserves_exact_duplicates_and_redirects() {
    let source = tempfile::tempdir().unwrap();
    let derived = tempfile::tempdir().unwrap();
    let path = source.path().join("test.mdx");
    fixture(&path);
    let original = fs::read(&path).unwrap();
    let index = derived.path().join("rev1.index");
    let control = Arc::default();
    let mut d = open(&path, control);
    let report = d.build_index(&index).unwrap();
    assert!(report.bytes <= lumoralingo_mdict_reader::MAX_INDEX_BYTES);
    assert!(report.scratch_upper_bytes <= lumoralingo_mdict_reader::MAX_INDEX_SCRATCH_BYTES);
    assert_eq!(d.io().record_reads, 0);
    assert_eq!(d.memory().unwrap().locator, 0, "no second in-memory index");
    d.use_index(&index).unwrap();
    for (term, text) in [
        ("A", "capital"),
        ("a", "small"),
        ("US", "country"),
        ("us", "pronoun"),
        ("link", "country"),
    ] {
        let p = d.lookup(term, 0, 8).unwrap();
        assert_eq!(
            d.load_document(p.documents[0].ordinal.parse().unwrap())
                .unwrap()
                .text,
            text
        );
    }
    assert_eq!(d.lookup("dup", 0, 1).unwrap().next_offset, Some(1));
    assert_eq!(d.lookup("dup", 1, 1).unwrap().documents.len(), 1);
    assert_eq!(d.memory().unwrap().locator, 0);
    assert_eq!(fs::read(&path).unwrap(), original);
    assert_eq!(fs::read_dir(source.path()).unwrap().count(), 1);
    assert_eq!(fs::read_dir(derived.path()).unwrap().count(), 1);
    let published = fs::read(&index).unwrap();
    assert!(
        d.build_index(&index).is_err(),
        "never overwrite a healthy index"
    );
    assert_eq!(fs::read(&index).unwrap(), published);
    assert_eq!(fs::read_dir(derived.path()).unwrap().count(), 1);
    let mut reopened = open(&path, Arc::default());
    reopened.use_index(&index).unwrap();
    assert_eq!(
        reopened.lookup("US", 0, 8).unwrap().documents[0].headword,
        "US"
    );
}
#[test]
fn standalone_sized_queries_preserve_exact_keys_and_misses_with_or_without_an_index() {
    let source = tempfile::tempdir().unwrap();
    let path = source.path().join("long-queries.mdx");
    let ascii = "a".repeat(2000);
    let unicode = "😀".repeat(2000);
    let mut builder = MdxBuilder::new();
    builder.add_entry(&ascii, "whole ASCII key").unwrap();
    builder.add_entry(&unicode, "whole Unicode key").unwrap();
    builder.finish(File::create(&path).unwrap()).unwrap();

    for indexed in [false, true] {
        let mut reader = open(&path, Arc::default());
        if indexed {
            let index = source.path().join("long-queries.index");
            reader.build_index(&index).unwrap();
            reader.use_index(&index).unwrap();
        }
        for (query, expected) in [(&ascii, "whole ASCII key"), (&unicode, "whole Unicode key")] {
            let page = reader.lookup(query, 0, 8).unwrap();
            assert_eq!(page.status, "found");
            assert_eq!(page.documents[0].headword, *query);
            assert_eq!(
                reader
                    .load_document(page.documents[0].ordinal.parse().unwrap())
                    .unwrap()
                    .text,
                expected
            );
        }
        assert_eq!(
            reader.lookup(&"z".repeat(2000), 0, 8).unwrap().status,
            "not-found"
        );
        assert_eq!(
            reader.lookup(&"z".repeat(8193), 0, 8).unwrap_err().code,
            "invalid-request"
        );
    }
}
#[test]
fn cancellation_and_source_replacement_never_trust_or_publish_stale_artifacts() {
    let source = tempfile::tempdir().unwrap();
    let derived = tempfile::tempdir().unwrap();
    let path = source.path().join("test.mdx");
    fixture(&path);
    let index = derived.path().join("rev1.index");
    let control = Arc::new(SourceControl::default());
    let d = open(&path, control.clone());
    d.build_index(&index).unwrap();
    control.cancel();
    assert_eq!(
        d.build_index(&derived.path().join("cancelled"))
            .unwrap_err()
            .code,
        "cancelled"
    );
    assert_eq!(fs::read_dir(derived.path()).unwrap().count(), 1);
    let mut b = MdxBuilder::new();
    b.add_entry("changed", "different source bytes").unwrap();
    b.finish(File::create(&path).unwrap()).unwrap();
    let mut replacement = open(&path, Arc::default());
    assert!(replacement.use_index(&index).is_err());
}
