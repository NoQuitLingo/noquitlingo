//! P0 direct-reader boundary. No network, body database, directory scanner or viewer.
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use mdictlib::{ChecksumPolicy, KeyOrdinal, Limits, MddFile, MdxFile, OpenOptions};
pub use mdictlib::{SourceControl, SourceReadStats};
use serde::Serialize;
use sha2::{Digest, Sha256};

mod audio;
pub use audio::decode_speex;
mod metrics;
mod persistent_index;
pub mod proof;
pub use persistent_index::{IndexReport, MAX_INDEX_BYTES, MAX_INDEX_SCRATCH_BYTES};

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
mod android_host;
#[cfg(target_vendor = "apple")]
mod c_api;
#[cfg(any(target_os = "android", target_vendor = "apple"))]
mod native_host;

pub const MIB: usize = 1024 * 1024;
// Internal wire budget must carry every standalone input of 2,000 Unicode
// scalars (up to 8,000 UTF-8 bytes); the standalone owner enforces that policy.
pub const MAX_QUERY_BYTES: usize = 8 * 1024;
const MAX_RESOURCE_PATH_BYTES: usize = 1024;
/// Source admission is independent of the bounded in-memory fallback locator.
pub const MAX_DICTIONARY_KEYS: u64 = 10_000_000;
const MAX_LOCATOR_KEYS: u64 = 1_000_000;
pub const MAX_PAGE: usize = 8;
pub const MAX_DOCUMENT_BYTES: usize = 2 * MIB;
pub const MAX_RESOURCE_BYTES: usize = 8 * MIB;
pub const MAX_COMPANION_BYTES: usize = 256 * 1024;
pub const MAX_REDIRECT_HOPS: usize = 16;

#[derive(Debug, Serialize)]
pub struct ReaderError {
    pub code: &'static str,
    pub detail: String,
}
pub type Result<T> = std::result::Result<T, ReaderError>;

impl std::fmt::Display for ReaderError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.detail)
    }
}
impl std::error::Error for ReaderError {}
impl From<mdictlib::Error> for ReaderError {
    fn from(e: mdictlib::Error) -> Self {
        let code = match &e {
            mdictlib::Error::Cancelled { .. } => "cancelled",
            mdictlib::Error::LimitExceeded { .. } | mdictlib::Error::AllocationFailed { .. } => {
                "limit-exceeded"
            }
            mdictlib::Error::Unsupported(_)
            | mdictlib::Error::MissingPasscode
            | mdictlib::Error::InvalidPasscode(_) => "unsupported",
            mdictlib::Error::SourceChanged { .. } => "source-changed",
            mdictlib::Error::Io(_) => "read-failed",
            _ => "invalid-dictionary",
        };
        Self {
            code,
            detail: e.to_string(),
        }
    }
}
impl From<std::io::Error> for ReaderError {
    fn from(e: std::io::Error) -> Self {
        Self {
            code: "read-failed",
            detail: e.to_string(),
        }
    }
}
fn error(code: &'static str, detail: &str) -> ReaderError {
    ReaderError {
        code,
        detail: detail.into(),
    }
}

/// Finite per-open limits; the spike admits one MDX and one MDD at a time.
/// Parser accounting excludes caller-owned results and is not process RSS.
pub fn reader_options(resource: bool) -> OpenOptions {
    let limits = Limits::new()
        .with_header_xml_bytes(MIB)
        .with_header_attributes(256)
        .with_key_index_bytes(8 * MIB)
        .with_record_index_bytes(8 * MIB)
        .with_block_metadata_bytes(8 * MIB)
        .with_compressed_block_bytes(16 * MIB)
        .with_decompressed_block_bytes(if resource { 16 * MIB } else { 4 * MIB })
        .with_key_block_entries(100_000)
        .with_materialized_record_bytes(if resource {
            MAX_RESOURCE_BYTES
        } else {
            MAX_DOCUMENT_BYTES
        })
        .with_locator_entries(MAX_LOCATOR_KEYS)
        .with_locator_bytes(32 * MIB)
        .with_working_memory_bytes(if resource { 48 * MIB } else { 64 * MIB });
    OpenOptions::new()
        .with_limits(limits)
        .with_checksum_policy(ChecksumPolicy::Verify)
}

#[derive(Debug, Serialize)]
pub struct Metadata {
    pub title: Option<String>,
    pub wire: String,
    pub encoding: Option<String>,
    pub encrypted: u8,
    pub keys: String,
}

#[derive(Debug, Serialize)]
pub struct DocumentRef {
    /// Physical ordinal kept as decimal text across JavaScript/JNI boundaries.
    pub ordinal: String,
    pub headword: String,
}

#[derive(Debug, Serialize)]
pub struct LookupPage {
    pub status: &'static str,
    pub basis: Option<String>,
    pub total: usize,
    pub documents: Vec<DocumentRef>,
    pub next_offset: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct Document {
    pub ordinal: String,
    pub headword: String,
    pub resolved_ordinal: String,
    /// Untrusted document, NOT sanitized HTML. Never insert it into a WebView.
    pub text: String,
    pub redirect_hops: usize,
}

#[derive(Clone, Debug, Serialize)]
pub struct MemoryReport {
    pub current: usize,
    pub peak: usize,
    pub metadata: usize,
    pub locator: usize,
    pub key_cache: usize,
    pub record_cache: usize,
}
impl From<mdictlib::MemoryUsage> for MemoryReport {
    fn from(m: mdictlib::MemoryUsage) -> Self {
        Self {
            current: m.current_bytes(),
            peak: m.peak_bytes(),
            metadata: m.metadata_bytes(),
            locator: m.locator_bytes(),
            key_cache: m.key_cache_bytes(),
            record_cache: m.record_cache_bytes(),
        }
    }
}
#[derive(Clone, Debug, Serialize)]
pub struct IoReport {
    pub reads: u64,
    pub bytes: u64,
    pub record_reads: u64,
    pub record_bytes: u64,
    pub largest_read: u64,
}
impl From<SourceReadStats> for IoReport {
    fn from(s: SourceReadStats) -> Self {
        Self {
            reads: s.reads,
            bytes: s.bytes,
            record_reads: s.record_reads,
            record_bytes: s.record_bytes,
            largest_read: s.largest_read,
        }
    }
}

pub struct Dictionary {
    mdx: MdxFile,
    control: Arc<SourceControl>,
    styles: HashMap<String, (String, String)>,
    index: Option<mdictlib::KeyIndex>,
}
impl Dictionary {
    /// Takes ownership; the host must open read-only. Does not reopen any path.
    pub fn from_file(file: File, len: u64, control: Arc<SourceControl>) -> Result<Self> {
        let mdx = MdxFile::from_owned_file(file, len, &reader_options(false), control.clone())?;
        admit_header(mdx.header())?;
        admit_key_count(mdx.len())?;
        let styles = parse_styles(mdx.header().attribute("StyleSheet"))?;
        Ok(Self {
            mdx,
            control,
            styles,
            index: None,
        })
    }
    pub fn metadata(&self) -> Metadata {
        metadata(self.mdx.header(), self.mdx.len())
    }
    pub fn memory(&self) -> Result<MemoryReport> {
        Ok(self.mdx.memory_usage()?.into())
    }
    pub fn io(&self) -> IoReport {
        self.control.stats().into()
    }

    pub fn lookup(&self, query: &str, offset: usize, limit: usize) -> Result<LookupPage> {
        validate_query(query)?;
        if !(1..=MAX_PAGE).contains(&limit) || offset > 1_000_000 {
            return Err(error("invalid-request", "invalid bounded page"));
        }
        self.control.checkpoint()?;
        let Some(page) = self.locate(query.trim(), offset, limit)? else {
            return Ok(LookupPage {
                status: "not-found",
                basis: None,
                total: 0,
                documents: vec![],
                next_offset: None,
            });
        };
        let mut documents = Vec::with_capacity(page.len());
        for ordinal in page.iter() {
            let key = self
                .mdx
                .key_at(ordinal)?
                .ok_or_else(|| error("invalid-dictionary", "missing key row"))?;
            documents.push(DocumentRef {
                ordinal: ordinal.get().to_string(),
                headword: key.key().into(),
            });
        }
        Ok(LookupPage {
            status: "found",
            basis: Some(format!("{:?}", page.basis())),
            total: page.total(),
            next_offset: (offset + documents.len() < page.total())
                .then_some(offset + documents.len()),
            documents,
        })
    }

    fn locate(
        &self,
        query: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Option<mdictlib::KeyMatchPage>> {
        self.control.checkpoint()?;
        Ok(match &self.index {
            Some(index) => self
                .mdx
                .locate_page_with_key_index(index, query, offset, limit)?,
            None => {
                if self.mdx.len() > MAX_LOCATOR_KEYS {
                    return Err(error(
                        "limit-exceeded",
                        "large source requires a persistent index",
                    ));
                }
                self.mdx.locate_page(query, offset, limit)?
            }
        })
    }

    pub fn load_document(&self, ordinal: u64) -> Result<Document> {
        self.control.checkpoint()?;
        let original = self
            .mdx
            .key_at(KeyOrdinal::new(ordinal))?
            .ok_or_else(|| error("invalid-request", "unknown physical record"))?;
        let mut seen = HashSet::new();
        let mut current = KeyOrdinal::new(ordinal);
        for hops in 0..=MAX_REDIRECT_HOPS {
            self.control.checkpoint()?;
            if !seen.insert(current) {
                return Err(error("redirect-cycle", "same-dictionary redirect cycle"));
            }
            let entry = self
                .mdx
                .entry_at(current)?
                .ok_or_else(|| error("invalid-dictionary", "missing record"))?;
            let text = entry.text().trim_end_matches('\0');
            if let Some(target) = text.strip_prefix("@@@LINK=") {
                if hops == MAX_REDIRECT_HOPS {
                    return Err(error("redirect-limit", "redirect hop limit"));
                }
                let target = target.trim_end_matches(['\r', '\n']);
                validate_query(target)?;
                let Some(page) = self.locate(target, 0, 1)? else {
                    return Err(error("redirect-missing", "redirect target absent"));
                };
                current = page
                    .get(0)
                    .ok_or_else(|| error("redirect-missing", "redirect target absent"))?;
                continue;
            }
            return Ok(Document {
                ordinal: ordinal.to_string(),
                headword: original.key().into(),
                resolved_ordinal: current.get().to_string(),
                text: substitute_styles(text, &self.styles)?,
                redirect_hops: hops,
            });
        }
        Err(error("redirect-limit", "redirect hop limit"))
    }
}

pub struct Resources {
    mdd: MddFile,
    control: Arc<SourceControl>,
}
impl Resources {
    pub fn from_file(file: File, len: u64, control: Arc<SourceControl>) -> Result<Self> {
        let mdd = MddFile::from_owned_file(file, len, &reader_options(true), control.clone())?;
        admit_header(mdd.header())?;
        Ok(Self { mdd, control })
    }
    pub fn sample_keys(&self, limit: usize) -> Result<Vec<String>> {
        if limit > 64 {
            return Err(error("invalid-request", "sample limit exceeds 64"));
        }
        self.mdd
            .keys()
            .take(limit)
            .map(|k| Ok(k?.into_key()))
            .collect()
    }
    pub fn metadata(&self) -> Metadata {
        metadata(self.mdd.header(), self.mdd.len())
    }
    pub fn memory(&self) -> Result<MemoryReport> {
        Ok(self.mdd.memory_usage()?.into())
    }
    pub fn io(&self) -> IoReport {
        self.control.stats().into()
    }
    pub fn read(&self, path: &str) -> Result<Option<Vec<u8>>> {
        self.control.checkpoint()?;
        let logical = logical_resource_path(path)?;
        for key in [format!("\\{}", logical.replace('/', "\\")), logical.clone()] {
            let Some(page) = self.mdd.locate_page(&key, 0, 1)? else {
                continue;
            };
            if page.total() != 1 {
                return Err(error("ambiguous-resource", "resource name is not unique"));
            }
            let span = self
                .mdd
                .span_at(page.get(0).unwrap())?
                .ok_or_else(|| error("invalid-dictionary", "resource span absent"))?;
            if span.len() > MAX_RESOURCE_BYTES as u64 {
                return Err(error("limit-exceeded", "resource exceeds 8 MiB"));
            }
            let resource = span.read()?;
            self.control.checkpoint()?;
            return Ok(Some(resource.into_parts().1));
        }
        Ok(None)
    }
}

fn metadata(h: &mdictlib::Header, keys: u64) -> Metadata {
    Metadata {
        title: h.title().map(str::to_owned),
        wire: h.generated_by_engine_version().into(),
        encoding: h.encoding_label().map(str::to_owned),
        encrypted: h.encryption_bits(),
        keys: keys.to_string(),
    }
}
fn admit_header(h: &mdictlib::Header) -> Result<()> {
    // Upstream also decodes v1 and other encodings. P0 approval is intentionally narrower.
    if !h.generated_by_engine_version().starts_with("2.") {
        return Err(error("unsupported", "P0 admits MDict wire v2 only"));
    }
    if h.encryption_bits() & !2 != 0 {
        return Err(error(
            "unsupported",
            "protected dictionaries are outside this milestone",
        ));
    }
    let encoding = h.encoding_label().unwrap_or("UTF-8").to_ascii_uppercase();
    if !matches!(encoding.as_str(), "UTF-8" | "UTF8" | "UTF-16" | "UTF-16LE") {
        return Err(error("unsupported", "unqualified encoding"));
    }
    Ok(())
}
fn validate_query(query: &str) -> Result<()> {
    if query.trim().is_empty() || query.len() > MAX_QUERY_BYTES || query.contains('\0') {
        return Err(error(
            "invalid-request",
            "query must be nonempty, NUL-free and at most 8192 UTF-8 bytes",
        ));
    }
    Ok(())
}
pub fn logical_resource_path(path: &str) -> Result<String> {
    if path.is_empty()
        || path.len() > MAX_RESOURCE_PATH_BYTES
        || path.contains(['\0', ':', '?', '#'])
    {
        return Err(error("invalid-resource", "invalid logical resource path"));
    }
    let path = path.replace('\\', "/");
    if path.starts_with("//") {
        return Err(error("invalid-resource", "machine/network path"));
    }
    let path = path.trim_start_matches('/');
    if path.is_empty()
        || path
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == "..")
    {
        return Err(error(
            "invalid-resource",
            "resource traversal or empty segment",
        ));
    }
    Ok(path.into())
}
/// Original files selected by the host are filesystem names, not MDD resource
/// URLs. Keep the folder grant and traversal checks independent of URL syntax.
pub fn open_scoped(root: &Path, logical: &str) -> Result<File> {
    if logical.len() > MAX_RESOURCE_PATH_BYTES
        || logical.contains(['\0', '\\'])
        || (cfg!(windows) && logical.contains([':', '?']))
        || logical
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
    {
        return Err(error("invalid-resource", "invalid relative file name"));
    }
    let root = root.canonicalize()?;
    let target: PathBuf = root.join(logical).canonicalize()?;
    if !target.starts_with(&root) {
        return Err(error("invalid-resource", "resource leaves granted root"));
    }
    Ok(File::open(target)?)
}
/// A bounded individual companion read; no whole MDX/MDD copy path exists here.
pub fn read_companion(mut file: File) -> Result<Vec<u8>> {
    let len = file.metadata()?.len();
    if len > MAX_COMPANION_BYTES as u64 {
        return Err(error("limit-exceeded", "companion exceeds 256 KiB"));
    }
    file.seek(SeekFrom::Start(0))?;
    let mut bytes = Vec::new();
    file.take(MAX_COMPANION_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_COMPANION_BYTES {
        return Err(error("limit-exceeded", "companion grew beyond budget"));
    }
    Ok(bytes)
}
pub fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn admit_key_count(keys: u64) -> Result<()> {
    if keys > MAX_DICTIONARY_KEYS {
        return Err(error("limit-exceeded", "source exceeds key budget"));
    }
    Ok(())
}

fn parse_styles(value: Option<&str>) -> Result<HashMap<String, (String, String)>> {
    let Some(value) = value.filter(|v| !v.is_empty()) else {
        return Ok(HashMap::new());
    };
    let lines: Vec<_> = value
        .trim_end_matches(['\r', '\n'])
        .split('\n')
        .map(|s| s.trim_end_matches('\r'))
        .collect();
    if !lines.len().is_multiple_of(3) || lines.len() > 3 * 256 {
        return Err(error(
            "unsupported",
            "invalid or excessive StyleSheet triplets",
        ));
    }
    let mut styles = HashMap::new();
    for triple in lines.as_chunks::<3>().0 {
        if triple[0].is_empty() || !triple[0].bytes().all(|b| b.is_ascii_digit()) {
            return Err(error("unsupported", "invalid StyleSheet id"));
        }
        if styles
            .insert(triple[0].into(), (triple[1].into(), triple[2].into()))
            .is_some()
        {
            return Err(error("unsupported", "duplicate StyleSheet id"));
        }
    }
    Ok(styles)
}
fn substitute_styles(text: &str, styles: &HashMap<String, (String, String)>) -> Result<String> {
    // A UTF-16 record can fit the wire-byte limit but expand beyond it in UTF-8.
    if text.len() > MAX_DOCUMENT_BYTES {
        return Err(error("limit-exceeded", "decoded document exceeds 2 MiB"));
    }
    if styles.is_empty() {
        return Ok(text.into());
    }
    let mut out = String::new();
    let mut remaining = text;
    let mut closing = "";
    while let Some(start) = remaining.find('`') {
        let after = &remaining[start + 1..];
        let Some(end) = after.find('`') else {
            break;
        };
        let id = &after[..end];
        if let Some((prefix, suffix)) = styles.get(id) {
            bounded_push(&mut out, &remaining[..start])?;
            bounded_push(&mut out, closing)?;
            bounded_push(&mut out, prefix)?;
            closing = suffix;
        } else {
            bounded_push(&mut out, &remaining[..start + end + 2])?;
        }
        remaining = &after[end + 1..];
        if out.len() > MAX_DOCUMENT_BYTES {
            return Err(error(
                "limit-exceeded",
                "stylesheet expansion exceeds document budget",
            ));
        }
    }
    if out.len() + remaining.len() + closing.len() > MAX_DOCUMENT_BYTES {
        return Err(error(
            "limit-exceeded",
            "stylesheet expansion exceeds document budget",
        ));
    }
    bounded_push(&mut out, remaining)?;
    bounded_push(&mut out, closing)?;
    Ok(out)
}
fn bounded_push(out: &mut String, part: &str) -> Result<()> {
    if part.len() > MAX_DOCUMENT_BYTES.saturating_sub(out.len()) {
        return Err(error(
            "limit-exceeded",
            "stylesheet expansion exceeds document budget",
        ));
    }
    out.push_str(part);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn large_source_admission_does_not_expand_the_memory_locator() {
        for keys in [1_000_001, 4_362_467, MAX_DICTIONARY_KEYS] {
            assert!(admit_key_count(keys).is_ok());
        }
        assert_eq!(
            admit_key_count(MAX_DICTIONARY_KEYS + 1).unwrap_err().code,
            "limit-exceeded"
        );
        assert_eq!(
            admit_key_count(u64::MAX).unwrap_err().code,
            "limit-exceeded"
        );
        assert_eq!(MAX_LOCATOR_KEYS, 1_000_000);
    }
    #[test]
    fn resource_paths_are_logical_not_machine_paths() {
        assert_eq!(
            logical_resource_path("\\images\\Apple.PNG").unwrap(),
            "images/Apple.PNG"
        );
        for path in [
            "../x",
            "a/../x",
            "C:/x",
            "https://x",
            "//server/x",
            "a//b",
            "a\0b",
            "",
            &"a".repeat(1025),
        ] {
            assert_eq!(
                logical_resource_path(path).unwrap_err().code,
                "invalid-resource"
            );
        }
    }
    #[test]
    fn original_filenames_are_not_resource_urls() {
        let root = tempfile::tempdir().unwrap();
        let name = if cfg!(windows) {
            "C#.mdx"
        } else {
            "C#: why?.mdx"
        };
        File::create(root.path().join(name)).unwrap();
        open_scoped(root.path(), name).unwrap();
        assert!(logical_resource_path(name).is_err());
        for path in ["../a", "/a", r"\\host\share", "a/../b", "a//b", ""] {
            assert_eq!(
                open_scoped(root.path(), path).unwrap_err().code,
                "invalid-resource"
            );
        }
    }

    #[test]
    fn stylesheet_triplets_are_bounded_and_substituted() {
        let styles = parse_styles(Some("1\n<b>\n</b>\n2\n<i>\n</i>")).unwrap();
        assert_eq!(
            substitute_styles("before`1`bold`2`italic", &styles).unwrap(),
            "before<b>bold</b><i>italic</i>"
        );
        assert!(parse_styles(Some("1\nonly")).is_err());
        assert!(parse_styles(Some("x\na\nb")).is_err());
    }
}
