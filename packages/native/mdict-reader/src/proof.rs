//! Shared proof orchestration used by the Windows helper and Android JNI harness.
use std::fs::File;
use std::sync::Arc;
use std::time::Instant;

use crate::{
    Dictionary, Document, IoReport, LookupPage, MemoryReport, Metadata, Resources, Result,
    SourceControl,
};
use serde::Serialize;

#[derive(Serialize)]
pub struct OpenReport {
    pub metadata: Metadata,
    pub io: IoReport,
    pub memory: MemoryReport,
}
#[derive(Serialize)]
pub struct QueryReport {
    pub query: String,
    pub cold_us: u128,
    pub warm_us: u128,
    pub page: LookupPage,
    pub document: Option<Document>,
    pub io_after_cold: IoReport,
    pub io_after_warm: IoReport,
    pub memory: MemoryReport,
}
#[derive(Serialize)]
pub struct AssetReport {
    pub logical_path: String,
    pub bytes: usize,
    pub sha256: String,
    pub read_us: u128,
}
#[derive(Serialize)]
pub struct ProofReport {
    pub engine: &'static str,
    pub mdx: OpenReport,
    pub queries: Vec<QueryReport>,
    pub mdd: Option<OpenReport>,
    pub image: Option<AssetReport>,
    pub audio: Option<AssetReport>,
    pub companion: Option<AssetReport>,
    pub final_io: IoReport,
    pub mdd_memory: Option<MemoryReport>,
    /// Actual process lifetime peak, including host/runtime; decimal bytes.
    pub process_peak_rss_bytes: Option<String>,
}

pub struct ProofOutput {
    pub report: ProofReport,
    pub image: Option<Vec<u8>>,
    pub audio: Option<Vec<u8>>,
}

/// All inputs are already open read-only descriptors. The returned document is
/// untrusted text. The harness displays it in a TextView, never a WebView.
pub fn run_proof(
    mdx: File,
    mdd: Option<File>,
    companion: Option<File>,
    queries: &[String],
    image_path: Option<&str>,
    audio_path: Option<&str>,
    control: Arc<SourceControl>,
) -> Result<ProofOutput> {
    if queries.is_empty() || queries.len() > 16 {
        return Err(crate::error("invalid-request", "proof needs 1..16 queries"));
    }
    let len = mdx.metadata()?.len();
    let dictionary = Dictionary::from_file(mdx, len, control.clone())?;
    let mdx = OpenReport {
        metadata: dictionary.metadata(),
        io: dictionary.io(),
        memory: dictionary.memory()?,
    };
    let mut results = vec![];
    for query in queries {
        let start = Instant::now();
        let page = dictionary.lookup(query, 0, crate::MAX_PAGE)?;
        let document = page
            .documents
            .first()
            .map(|d| dictionary.load_document(d.ordinal.parse().unwrap()))
            .transpose()?;
        let cold_us = start.elapsed().as_micros();
        let io_after_cold = dictionary.io();
        let start = Instant::now();
        let warm = dictionary.lookup(query, 0, crate::MAX_PAGE)?;
        if let Some(d) = warm.documents.first() {
            dictionary.load_document(d.ordinal.parse().unwrap())?;
        }
        let warm_us = start.elapsed().as_micros();
        control.checkpoint()?;
        results.push(QueryReport {
            query: query.clone(),
            cold_us,
            warm_us,
            page,
            document,
            io_after_cold,
            io_after_warm: dictionary.io(),
            memory: dictionary.memory()?,
        });
    }
    let before_mdd = control.stats();
    let resources = mdd
        .map(|f| {
            let len = f.metadata()?.len();
            Resources::from_file(f, len, control.clone())
        })
        .transpose()?;
    let mdd = resources
        .as_ref()
        .map(|r| {
            Ok::<_, crate::ReaderError>(OpenReport {
                metadata: r.metadata(),
                io: IoReport {
                    reads: r.io().reads - before_mdd.reads,
                    bytes: r.io().bytes - before_mdd.bytes,
                    record_reads: r.io().record_reads - before_mdd.record_reads,
                    record_bytes: r.io().record_bytes - before_mdd.record_bytes,
                    largest_read: r.io().largest_read,
                },
                memory: r.memory()?,
            })
        })
        .transpose()?;
    let (image, image_bytes) = read_asset(resources.as_ref(), image_path)?;
    let (audio, audio_bytes) = read_asset(resources.as_ref(), audio_path)?;
    let companion = companion
        .map(|f| {
            control.checkpoint()?;
            let start = Instant::now();
            let bytes = crate::read_companion(f)?;
            control.checkpoint()?;
            Ok::<_, crate::ReaderError>(AssetReport {
                logical_path: "selected companion stylesheet".into(),
                bytes: bytes.len(),
                sha256: crate::sha256(&bytes),
                read_us: start.elapsed().as_micros(),
            })
        })
        .transpose()?;
    let mdd_memory = resources.as_ref().map(Resources::memory).transpose()?;
    Ok(ProofOutput {
        report: ProofReport {
            engine: "mdictlib 0.2.8 + LumoraLingo owned-descriptor/control patch",
            mdx,
            queries: results,
            mdd,
            image,
            audio,
            companion,
            final_io: control.stats().into(),
            mdd_memory,
            process_peak_rss_bytes: crate::metrics::process_peak_rss_bytes(),
        },
        image: image_bytes,
        audio: audio_bytes,
    })
}

fn read_asset(
    resources: Option<&Resources>,
    path: Option<&str>,
) -> Result<(Option<AssetReport>, Option<Vec<u8>>)> {
    let Some(path) = path.filter(|p| !p.is_empty()) else {
        return Ok((None, None));
    };
    let r = resources
        .ok_or_else(|| crate::error("invalid-request", "resource requested without MDD"))?;
    let start = Instant::now();
    let bytes = r
        .read(path)?
        .ok_or_else(|| crate::error("resource-missing", "requested MDD resource absent"))?;
    let report = AssetReport {
        logical_path: path.into(),
        bytes: bytes.len(),
        sha256: crate::sha256(&bytes),
        read_us: start.elapsed().as_micros(),
    };
    Ok((Some(report), Some(bytes)))
}
