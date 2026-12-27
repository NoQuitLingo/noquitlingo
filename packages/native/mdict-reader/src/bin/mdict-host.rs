//! One bounded command per owned helper process. Only the trusted native host
//! supplies paths. Neither user documents nor renderer IPC may invoke this CLI.
use noquitlingo_mdict_reader::{
    Dictionary, ReaderError, Resources, Result, SourceControl, open_scoped,
};
use serde::Deserialize;
use std::{
    io::{self, BufRead, Read, Write},
    path::PathBuf,
    sync::Arc,
};

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "kebab-case", deny_unknown_fields)]
enum Request {
    /// Host-scoped bytes follow the command line on stdin; no paths or source access.
    DecodeSpeex {
        bytes: usize,
    },
    Check {
        root: PathBuf,
        mdx: String,
    },
    Lookup {
        root: PathBuf,
        mdx: String,
        index: Option<PathBuf>,
        query: String,
        offset: usize,
    },
    Document {
        root: PathBuf,
        mdx: String,
        index: Option<PathBuf>,
        ordinal: String,
    },
    Resource {
        root: PathBuf,
        mdd: String,
        path: String,
    },
    BuildIndex {
        root: PathBuf,
        mdx: String,
        destination: PathBuf,
    },
}
fn dictionary(
    root: &std::path::Path,
    mdx: &str,
    index: Option<&std::path::Path>,
) -> Result<Dictionary> {
    let file = open_scoped(root, mdx)?;
    let len = file.metadata()?.len();
    let mut reader = Dictionary::from_file(file, len, Arc::default())?;
    if let Some(index) = index {
        reader.use_index(index)?;
    }
    Ok(reader)
}
fn run() -> Result<()> {
    let mut input = Vec::new();
    io::stdin()
        .lock()
        .take(65537)
        .read_until(b'\n', &mut input)?;
    if input.len() > 65536 {
        return Err(invalid());
    }
    let request: Request = serde_json::from_slice(&input).map_err(|_| invalid())?;
    let (data, binary) = match request {
        Request::DecodeSpeex { bytes } => {
            if bytes > noquitlingo_mdict_reader::MAX_RESOURCE_BYTES {
                return Err(invalid());
            }
            let mut input = Vec::new();
            io::stdin()
                .lock()
                .take(bytes as u64 + 1)
                .read_to_end(&mut input)?;
            if input.len() != bytes {
                return Err(invalid());
            }
            let wav = noquitlingo_mdict_reader::decode_speex(&input, &SourceControl::default())?;
            (serde_json::json!({"bytes":wav.len()}), Some(wav))
        }
        Request::Check { root, mdx } => {
            let reader = dictionary(&root, &mdx, None)?;
            (serde_json::to_value(reader.metadata()).unwrap(), None)
        }
        Request::Lookup {
            root,
            mdx,
            index,
            query,
            offset,
        } => {
            let reader = dictionary(&root, &mdx, index.as_deref())?;
            (
                serde_json::to_value(reader.lookup(&query, offset, 8)?).unwrap(),
                None,
            )
        }
        Request::Document {
            root,
            mdx,
            index,
            ordinal,
        } => {
            let reader = dictionary(&root, &mdx, index.as_deref())?;
            let ordinal = ordinal.parse().map_err(|_| invalid())?;
            (
                serde_json::to_value(reader.load_document(ordinal)?).unwrap(),
                None,
            )
        }
        Request::Resource { root, mdd, path } => {
            let file = open_scoped(&root, &mdd)?;
            let len = file.metadata()?.len();
            let reader = Resources::from_file(file, len, Arc::new(SourceControl::default()))?;
            let bytes = reader.read(&path)?.ok_or(ReaderError {
                code: "resource-missing",
                detail: "resource absent".into(),
            })?;
            (serde_json::json!({"bytes": bytes.len()}), Some(bytes))
        }
        Request::BuildIndex {
            root,
            mdx,
            destination,
        } => {
            let root = root.canonicalize()?;
            let parent = destination.parent().ok_or_else(invalid)?.canonicalize()?;
            if parent.starts_with(&root) {
                return Err(invalid());
            }
            let reader = dictionary(&root, &mdx, None)?;
            (
                serde_json::to_value(reader.build_index(&destination)?).unwrap(),
                None,
            )
        }
    };
    let mut out = io::stdout().lock();
    writeln!(
        out,
        "{}",
        serde_json::json!({ "status": "ok", "data": data })
    )?;
    if let Some(bytes) = binary {
        out.write_all(&bytes)?;
    }
    Ok(())
}
fn invalid() -> ReaderError {
    ReaderError {
        code: "invalid-request",
        detail: "invalid host command".into(),
    }
}
fn main() {
    // Controlled codes only. Never return filesystem detail/publisher text in
    // errors. A panic terminates this disposable worker; no late publication.
    if let Err(error) = run() {
        println!(
            "{}",
            serde_json::json!({ "status": "error", "code": error.code })
        );
        std::process::exit(1);
    }
}
