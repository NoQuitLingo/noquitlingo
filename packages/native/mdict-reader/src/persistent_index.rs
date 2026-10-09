//! Rebuildable, source-bound upstream indexes. No definition/resource extraction.
use std::fs::File;
use std::io::{Seek, SeekFrom, Write};
use std::path::Path;

use mdictlib::{ChecksumPolicy, KEY_INDEX_REVISION, KeyIndexOptions};
use serde::Serialize;

use crate::{Dictionary, MIB, Result, error};

pub const MAX_INDEX_BYTES: u64 = 64 * MIB as u64;
pub const MAX_INDEX_SCRATCH_BYTES: u64 = 512 * MIB as u64;
pub const MAX_INDEX_ROWS: u64 = 1_000_000;

#[derive(Debug, Serialize)]
pub struct IndexReport {
    pub revision: &'static str,
    pub bytes: u64,
    /// Conservative upper bound, not measured disk or process RSS.
    pub scratch_upper_bytes: u64,
    pub sort_memory_bytes: usize,
    pub source_bytes: String,
    pub source_modified_ns: String,
    pub rows: String,
}
fn options(scratch: &Path) -> KeyIndexOptions {
    KeyIndexOptions::new()
        .with_max_index_bytes(MAX_INDEX_BYTES)
        .with_max_metadata_bytes(256 * 1024)
        .with_build_memory_bytes(8 * MIB)
        .with_chunk_bytes(64 * 1024)
        .with_scratch_directory(scratch)
        .with_checksum_policy(ChecksumPolicy::Verify)
}

impl Dictionary {
    pub fn use_index(&mut self, path: &Path) -> Result<()> {
        self.control.checkpoint()?;
        let expected = self.mdx.key_index_source_identity()?;
        let index = self.mdx.open_key_index(
            path,
            &expected,
            &options(path.parent().unwrap_or(Path::new("."))),
        )?;
        self.control.checkpoint()?;
        self.index = Some(index);
        Ok(())
    }

    /// The host supplies an app-owned, source/revision-namespaced NEW destination.
    /// Never overwrite an active artifact; host atomically publishes its catalog
    /// pointer only after this call and its own complete-pair identity check.
    pub fn build_index(&self, destination: &Path) -> Result<IndexReport> {
        self.control.checkpoint()?;
        if self.mdx.len() > MAX_INDEX_ROWS {
            return Err(error(
                "limit-exceeded",
                "oversized indexes require separate real-corpus qualification",
            ));
        }
        let before = self.mdx.key_index_source_identity()?;
        // Preflight keys only, without building a second index. The pinned
        // normalizer only removes characters or lowercases them. Sum the larger
        // original/lowercase UTF-8 size as an upper bound. External sort retains
        // at most input + output runs concurrently; 8x text + 128x rows + 8 MiB
        // covers its four sections, run framing, merge passes and destination.
        let mut text_upper = 0u64;
        for key in self.mdx.keys() {
            self.control.checkpoint()?;
            let key = key?;
            let lower_bytes: usize = key
                .key()
                .chars()
                .flat_map(char::to_lowercase)
                .map(char::len_utf8)
                .sum();
            text_upper = text_upper
                .checked_add(key.key().len().max(lower_bytes) as u64)
                .ok_or_else(|| error("limit-exceeded", "index text budget overflow"))?;
            if text_upper > MAX_INDEX_BYTES {
                return Err(error("limit-exceeded", "index text budget exceeded"));
            }
        }
        let scratch_upper = text_upper
            .checked_mul(8)
            .and_then(|n| {
                self.mdx
                    .len()
                    .checked_mul(128)
                    .and_then(|rows| n.checked_add(rows))
            })
            .and_then(|n| n.checked_add(8 * MIB as u64))
            .ok_or_else(|| error("limit-exceeded", "index scratch budget overflow"))?;
        if scratch_upper > MAX_INDEX_SCRATCH_BYTES {
            return Err(error("limit-exceeded", "index scratch budget exceeded"));
        }
        let parent = destination
            .parent()
            .ok_or_else(|| error("invalid-request", "index destination needs parent"))?;
        let staging = tempfile::Builder::new()
            .prefix("mdict-stage-")
            .tempdir_in(parent)?;
        let artifact = staging.path().join("index");
        let file = File::options()
            .create_new(true)
            .write(true)
            .read(true)
            .open(&artifact)?;
        let mut sink = BoundedSink { file, position: 0 };
        let opts = options(staging.path());
        let report = self
            .mdx
            .build_key_index(&mut sink, &opts, || self.control.checkpoint().is_err())?;
        sink.flush()?;
        sink.file.sync_all()?;
        drop(sink);
        self.control.checkpoint()?;
        if before != self.mdx.key_index_source_identity()? || before != report.source_identity() {
            return Err(error(
                "source-changed",
                "source changed during index construction",
            ));
        }
        // Validate fixed header against the same live source; lazy sections carry
        // checksums and prove positive candidates against the source on lookup.
        drop(self.mdx.open_key_index(&artifact, &before, &opts)?);
        self.control.checkpoint()?;
        // Publish only a complete synced artifact, atomically and without
        // replacing an existing destination. Android app SELinux domains deny
        // hard links, so use the kernel's no-replace rename there instead.
        publish_index(&artifact, destination)?;
        Ok(IndexReport {
            revision: KEY_INDEX_REVISION,
            bytes: report.bytes_written(),
            scratch_upper_bytes: scratch_upper,
            sort_memory_bytes: opts.build_memory_bytes(),
            source_bytes: before.source_bytes().to_string(),
            source_modified_ns: before.source_modified_unix_nanos().to_string(),
            rows: before.key_count().to_string(),
        })
    }
}

#[cfg(target_os = "android")]
fn publish_index(artifact: &Path, destination: &Path) -> std::io::Result<()> {
    use rustix::fs::{CWD, RenameFlags, renameat_with};
    // Fail closed if this filesystem/kernel cannot provide NOREPLACE. Never
    // substitute an existence check followed by an overwriting rename.
    renameat_with(CWD, artifact, CWD, destination, RenameFlags::NOREPLACE).map_err(Into::into)
}

#[cfg(not(target_os = "android"))]
fn publish_index(artifact: &Path, destination: &Path) -> std::io::Result<()> {
    std::fs::hard_link(artifact, destination)
}

struct BoundedSink {
    file: File,
    position: u64,
}
impl Write for BoundedSink {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() as u64 > MAX_INDEX_BYTES.saturating_sub(self.position) {
            return Err(std::io::Error::other("index output exceeds budget"));
        }
        let n = self.file.write(bytes)?;
        self.position += n as u64;
        Ok(n)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}
impl Seek for BoundedSink {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        let next = self.file.seek(pos)?;
        if next > MAX_INDEX_BYTES {
            return Err(std::io::Error::other("index seek exceeds budget"));
        }
        self.position = next;
        Ok(next)
    }
}
