use lumoralingo_mdict_reader::{
    Dictionary, MAX_DOCUMENT_BYTES, MAX_RESOURCE_BYTES, Resources, SourceControl,
};
use mdictlib::{MddBuilder, MdxBuilder, WriteEncoding, WriteOptions};
use std::fs::{self, File};
use std::sync::Arc;

#[test]
fn stylesheet_header_substitution_and_empty_header_are_real_container_paths() {
    for stylesheet in ["", "1\n<b>\n</b>\n2\n<i>\n</i>"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("style.mdx");
        let mut builder = MdxBuilder::new();
        builder.header_attribute("StyleSheet", stylesheet).unwrap();
        builder.add_entry("word", "before`1`bold`2`italic").unwrap();
        builder.finish(File::create(&path).unwrap()).unwrap();
        let d = Dictionary::from_file(
            File::open(&path).unwrap(),
            fs::metadata(path).unwrap().len(),
            Arc::default(),
        )
        .unwrap();
        let p = d.lookup("word", 0, 1).unwrap();
        let document = d
            .load_document(p.documents[0].ordinal.parse().unwrap())
            .unwrap();
        assert_eq!(
            document.text,
            if stylesheet.is_empty() {
                "before`1`bold`2`italic"
            } else {
                "before<b>bold</b><i>italic</i>"
            }
        );
    }
}
#[test]
fn oversized_found_document_is_not_a_miss_or_silent_truncation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("oversized.mdx");
    let mut builder = MdxBuilder::new();
    builder
        .add_entry("big", &"x".repeat(MAX_DOCUMENT_BYTES + 1))
        .unwrap();
    builder.finish(File::create(&path).unwrap()).unwrap();
    let c = Arc::new(SourceControl::default());
    let d = Dictionary::from_file(
        File::open(&path).unwrap(),
        fs::metadata(path).unwrap().len(),
        c.clone(),
    )
    .unwrap();
    let page = d.lookup("big", 0, 1).unwrap();
    assert_eq!(page.status, "found");
    assert_eq!(
        d.load_document(page.documents[0].ordinal.parse().unwrap())
            .unwrap_err()
            .code,
        "limit-exceeded"
    );
    assert_eq!(
        c.stats().record_reads,
        0,
        "record size fails before payload read"
    );
}
#[test]
fn utf16_document_expansion_respects_the_decoded_utf8_limit() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("utf16.mdx");
    let mut builder =
        MdxBuilder::with_options(WriteOptions::new().with_encoding(WriteEncoding::Utf16Le));
    builder
        .add_entry("big", &"汉".repeat(MAX_DOCUMENT_BYTES / 3 + 1))
        .unwrap();
    builder.finish(File::create(&path).unwrap()).unwrap();
    let d = Dictionary::from_file(
        File::open(&path).unwrap(),
        fs::metadata(path).unwrap().len(),
        Arc::default(),
    )
    .unwrap();
    let page = d.lookup("big", 0, 1).unwrap();
    assert_eq!(page.status, "found");
    assert_eq!(
        d.load_document(page.documents[0].ordinal.parse().unwrap())
            .unwrap_err()
            .code,
        "limit-exceeded"
    );
}
#[test]
fn oversized_mdd_resource_is_rejected_before_record_materialization() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("oversized.mdd");
    let mut builder = MddBuilder::new();
    builder
        .add_resource("\\big.bin", &vec![1; MAX_RESOURCE_BYTES + 1])
        .unwrap();
    builder.finish(File::create(&path).unwrap()).unwrap();
    let c = Arc::new(SourceControl::default());
    let r = Resources::from_file(
        File::open(&path).unwrap(),
        fs::metadata(path).unwrap().len(),
        c.clone(),
    )
    .unwrap();
    assert_eq!(r.read("big.bin").unwrap_err().code, "limit-exceeded");
    assert_eq!(c.stats().record_reads, 0);
}
#[test]
fn case_collision_rejects_normalized_resource_but_exact_case_is_retained() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cases.mdd");
    let mut builder = MddBuilder::new();
    builder.add_resource("\\img\\A.png", b"upper").unwrap();
    builder.add_resource("\\img\\a.png", b"lower").unwrap();
    builder.finish(File::create(&path).unwrap()).unwrap();
    let r = Resources::from_file(
        File::open(&path).unwrap(),
        fs::metadata(path).unwrap().len(),
        Arc::default(),
    )
    .unwrap();
    assert_eq!(r.read("img/A.png").unwrap().unwrap(), b"upper");
    assert_eq!(r.read("img/a.png").unwrap().unwrap(), b"lower");
    assert_eq!(r.read("IMG/A.PNG").unwrap_err().code, "ambiguous-resource");
}
