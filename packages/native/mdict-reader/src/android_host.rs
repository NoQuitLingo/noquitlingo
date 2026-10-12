//! Production Expo binding. Borrowed SAF PFD remains owned by Kotlin throughout
//! the call; Rust owns/closes its duplicate and reads positionally.
use crate::{Dictionary, Resources, Result, SourceControl, error};
use jni::{
    JNIEnv,
    objects::{JByteArray, JClass, JObject, JString},
    sys::{jint, jlong, jobjectArray},
};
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
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_localdictionaries_NativeReader_begin(
    _: JNIEnv,
    _: JClass,
) -> jlong {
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
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_localdictionaries_NativeReader_cancel(
    _: JNIEnv,
    _: JClass,
    id: jlong,
) {
    if let Ok(jobs) = jobs().lock()
        && let Some(c) = jobs.get(&id)
    {
        c.cancel();
    }
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_localdictionaries_NativeReader_finish(
    _: JNIEnv,
    _: JClass,
    id: jlong,
) {
    if let Ok(mut jobs) = jobs().lock() {
        jobs.remove(&id);
    }
}
fn execute(
    env: &mut JNIEnv,
    id: i64,
    fd: jint,
    command: JString,
) -> Result<(serde_json::Value, Option<Vec<u8>>)> {
    let command: String = env
        .get_string(&command)
        .map_err(|_| error("invalid-request", "command"))?
        .into();
    if command.len() > 65536 || fd < 0 {
        return Err(error("invalid-request", "bounded command"));
    }
    let command: Command =
        serde_json::from_str(&command).map_err(|_| error("invalid-request", "command"))?;
    let c = jobs()
        .lock()
        .map_err(|_| error("worker-failed", "lock"))?
        .get(&id)
        .cloned()
        .ok_or_else(|| error("cancelled", "retired job"))?;
    c.checkpoint()?;
    // SAFETY: Kotlin retains its PFD until this synchronous function returns.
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
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_localdictionaries_NativeReader_run(
    mut env: JNIEnv,
    _: JClass,
    id: jlong,
    fd: jint,
    command: JString,
) -> jobjectArray {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        execute(&mut env, id, fd, command)
    }))
    .unwrap_or_else(|_| Err(error("worker-failed", "native panic")));
    response(&mut env, result)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_localdictionaries_NativeReader_decodeSpeex(
    mut env: JNIEnv,
    _: JClass,
    id: jlong,
    input: JByteArray,
) -> jobjectArray {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let control = jobs()
            .lock()
            .map_err(|_| error("worker-failed", "lock"))?
            .get(&id)
            .cloned()
            .ok_or_else(|| error("cancelled", "retired job"))?;
        control.checkpoint()?;
        let size = env
            .get_array_length(&input)
            .map_err(|_| error("invalid-request", "audio"))?;
        if size < 0 || size as usize > crate::MAX_RESOURCE_BYTES {
            return Err(error("limit-exceeded", "audio input"));
        }
        let bytes = env
            .convert_byte_array(&input)
            .map_err(|_| error("read-failed", "audio"))?;
        let wav = crate::decode_speex(&bytes, &control)?;
        Ok((serde_json::json!({"bytes":wav.len()}), Some(wav)))
    }))
    .unwrap_or_else(|_| Err(error("worker-failed", "native panic")));
    response(&mut env, result)
}

fn response(
    env: &mut JNIEnv,
    result: Result<(serde_json::Value, Option<Vec<u8>>)>,
) -> jobjectArray {
    let (json, bytes) = match result {
        Ok((data, bytes)) => (
            serde_json::json!({"status":"ok","data":data}).to_string(),
            bytes,
        ),
        Err(e) => (
            serde_json::json!({"status":"error","code":e.code}).to_string(),
            None,
        ),
    };
    let converted = (|| -> jni::errors::Result<jobjectArray> {
        let a = env.new_object_array(2, "java/lang/Object", JObject::null())?;
        let json = env.new_string(json)?;
        env.set_object_array_element(&a, 0, json)?;
        if let Some(bytes) = bytes {
            let bytes = env.byte_array_from_slice(&bytes)?;
            env.set_object_array_element(&a, 1, bytes)?;
        }
        Ok(a.into_raw())
    })();
    match converted {
        Ok(array) => array,
        Err(_) => {
            let _ = env.throw_new("java/lang/IllegalStateException", "bounded response failed");
            std::ptr::null_mut()
        }
    }
}
