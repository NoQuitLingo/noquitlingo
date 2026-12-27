//! NoQuitLingo's descriptor-spike control and read instrumentation.
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use crate::{Error, Result};

/// Shared cooperative cancellation and input-read counters (not a memory meter).
#[derive(Debug, Default)]
pub struct SourceControl {
    cancelled: AtomicBool,
    reads: AtomicU64,
    bytes: AtomicU64,
    record_reads: AtomicU64,
    record_bytes: AtomicU64,
    largest_read: AtomicU64,
}

/// Successful positional reads, including repeat reads; never bytes written.
#[derive(Debug, Clone, Copy, Default)]
pub struct SourceReadStats {
    /// Number of successful reads.
    pub reads: u64,
    /// Total bytes read, not distinct bytes.
    pub bytes: u64,
    /// Number of record-block reads.
    pub record_reads: u64,
    /// Compressed record-block bytes read.
    pub record_bytes: u64,
    /// Largest single read.
    pub largest_read: u64,
}

impl SourceControl {
    /// Requests cancellation. A control is never reset/reused after cancellation.
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }

    /// Checks cancellation before reads, cached work and locator preparation.
    ///
    /// # Errors
    /// Returns `Cancelled` when requested. A running bounded decompression or
    /// sort is not interrupted inside its allocation/codec implementation.
    pub fn checkpoint(&self) -> Result<()> {
        if self.cancelled.load(Ordering::Acquire) {
            Err(Error::Cancelled { operation: "direct reader" })
        } else {
            Ok(())
        }
    }

    /// Takes a non-transactional diagnostic snapshot.
    pub fn stats(&self) -> SourceReadStats {
        SourceReadStats {
            reads: self.reads.load(Ordering::Relaxed),
            bytes: self.bytes.load(Ordering::Relaxed),
            record_reads: self.record_reads.load(Ordering::Relaxed),
            record_bytes: self.record_bytes.load(Ordering::Relaxed),
            largest_read: self.largest_read.load(Ordering::Relaxed),
        }
    }

    pub(crate) fn record_read(&self, len: usize, context: &str) {
        let len = len as u64;
        self.reads.fetch_add(1, Ordering::Relaxed);
        self.bytes.fetch_add(len, Ordering::Relaxed);
        self.largest_read.fetch_max(len, Ordering::Relaxed);
        if context == "record block" {
            self.record_reads.fetch_add(1, Ordering::Relaxed);
            self.record_bytes.fetch_add(len, Ordering::Relaxed);
        }
    }
}
