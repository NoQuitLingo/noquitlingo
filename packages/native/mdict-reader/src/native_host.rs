//! Shared mobile host. Borrowed descriptors remain owned by the platform until
//! execution returns; Rust owns/closes only its duplicate and reads positionally.
use crate::{Dictionary, Resources, Result, SourceControl, error};
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs::File,
    os::fd::BorrowedFd,
    path::PathBuf,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicI64, Ordering},
    },
};
static JOBS: OnceLock<Mutex<HashMap<i64, Arc<SourceControl>>>> = OnceLock::new();
static NEXT: AtomicI64 = AtomicI64::new(1);
fn jobs() -> &'static Mutex<HashMap<i64, Arc<SourceControl>>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}
pub fn begin() -> i64 {
    let Ok(mut jobs) = jobs().lock() else {
        return 0;
    };
    if jobs.len() >= 8 {
        return 0;
    }
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    jobs.insert(id, Arc::default());
    id
}
pub fn cancel(id: i64) {
    if let Ok(jobs) = jobs().lock()
        && let Some(control) = jobs.get(&id)
    {
        control.cancel();
    }
}
pub fn finish(id: i64) {
    if let Ok(mut jobs) = jobs().lock() {
        jobs.remove(&id);
    }
}
fn control(id: i64) -> Result<Arc<SourceControl>> {
    let control = jobs()
        .lock()
        .map_err(|_| error("worker-failed", "lock"))?
        .get(&id)
        .cloned()
        .ok_or_else(|| error("cancelled", "retired job"))?;
    control.checkpoint()?;
    Ok(control)
}
#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "kebab-case", deny_unknown_fields)]
enum Command {
    Check,
    Lookup {
        query: String,
        offset: usize,
        index: Option<PathBuf>,
    },
    Document {
        ordinal: String,
        index: Option<PathBuf>,
    },
    Resource {
        path: String,
    },
    BuildIndex {
        destination: PathBuf,
    },
}
pub type Response = Result<(serde_json::Value, Option<Vec<u8>>)>;
/// The native caller must keep `fd` open until this function returns.
pub fn execute(id: i64, fd: i32, command: &str) -> Response {
    if command.len() > 65536 || fd < 0 {
        return Err(error("invalid-request", "bounded command"));
    }
    let command: Command =
        serde_json::from_str(command).map_err(|_| error("invalid-request", "command"))?;
    let c = control(id)?;
    // SAFETY: the trusted native caller retains its descriptor throughout this call.
    let file = File::from(unsafe { BorrowedFd::borrow_raw(fd) }.try_clone_to_owned()?);
    let len = file.metadata()?.len();
    if let Command::Resource { path } = command {
        let r = Resources::from_file(file, len, c.clone())?;
        let bytes = r
            .read(&path)?
            .ok_or_else(|| error("resource-missing", "absent"))?;
        c.checkpoint()?;
        return Ok((serde_json::json!({"bytes":bytes.len()}), Some(bytes)));
    }
    let mut d = Dictionary::from_file(file, len, c.clone())?;
    let result = match command {
        Command::Check => serde_json::to_value(d.metadata()).unwrap(),
        Command::Lookup {
            query,
            offset,
            index,
        } => {
            if let Some(index) = index {
                d.use_index(&index)?;
            }
            serde_json::to_value(d.lookup(&query, offset, 8)?).unwrap()
        }
        Command::Document { ordinal, index } => {
            if let Some(index) = index {
                d.use_index(&index)?;
            }
            serde_json::to_value(
                d.load_document(
                    ordinal
                        .parse()
                        .map_err(|_| error("invalid-request", "record"))?,
                )?,
            )
            .unwrap()
        }
        Command::BuildIndex { destination } => {
            serde_json::to_value(d.build_index(&destination)?).unwrap()
        }
        Command::Resource { .. } => unreachable!(),
    };
    c.checkpoint()?;
    Ok((result, None))
}
pub fn speex(id: i64, input: &[u8]) -> Response {
    let c = control(id)?;
    let wav = crate::decode_speex(input, &c)?;
    Ok((serde_json::json!({"bytes":wav.len()}), Some(wav)))
}
pub fn envelope(result: Response) -> (String, Option<Vec<u8>>) {
    match result {
        Ok((data, bytes)) => (
            serde_json::json!({"status":"ok","data":data}).to_string(),
            bytes,
        ),
        Err(e) => (
            serde_json::json!({"status":"error","code":e.code}).to_string(),
            None,
        ),
    }
}
