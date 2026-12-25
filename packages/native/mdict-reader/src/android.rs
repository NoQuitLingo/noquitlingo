//! JNI spike only. Borrowed Java descriptors are duplicated and Rust owns/closes
//! the duplicate. Container reads are positional; duplicated offsets are not
//! assumed to be independent. The bounded companion read has exclusive host
//! ownership. Kotlin keeps the original PFD alive during calls.
use std::fs::File;
use std::os::fd::BorrowedFd;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use jni::JNIEnv;
use jni::objects::{JClass, JObject, JString};
use jni::sys::{jint, jlong, jobjectArray};

use crate::{ReaderError, SourceControl};

type Job = Option<(i64, Arc<SourceControl>)>;
static JOB: OnceLock<Mutex<Job>> = OnceLock::new();
static NEXT_ID: AtomicI64 = AtomicI64::new(1);

fn jobs() -> &'static Mutex<Job> {
    JOB.get_or_init(|| Mutex::new(None))
}
fn duplicate(fd: jint) -> crate::Result<File> {
    if fd < 0 {
        return Err(crate::error("invalid-request", "invalid descriptor"));
    }
    // SAFETY: Kotlin owns this open descriptor until the synchronous call returns.
    // try_clone_to_owned uses a fallible OS duplication; Rust never closes fd itself.
    Ok(File::from(
        unsafe { BorrowedFd::borrow_raw(fd) }.try_clone_to_owned()?,
    ))
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_noquitlingo_mdictp0_NativeReader_begin(
    mut env: JNIEnv,
    _: JClass,
) -> jlong {
    let Ok(mut jobs) = jobs().lock() else {
        let _ = env.throw_new("java/lang/IllegalStateException", "job lock");
        return 0;
    };
    if jobs.is_some() {
        let _ = env.throw_new("java/lang/IllegalStateException", "proof already running");
        return 0;
    }
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    *jobs = Some((id, Arc::new(SourceControl::default())));
    id
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_noquitlingo_mdictp0_NativeReader_cancel(
    _: JNIEnv,
    _: JClass,
    id: jlong,
) {
    if let Ok(jobs) = jobs().lock()
        && let Some((current, control)) = jobs.as_ref()
        && *current == id
    {
        control.cancel();
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_noquitlingo_mdictp0_NativeReader_finish(
    _: JNIEnv,
    _: JClass,
    id: jlong,
) {
    if let Ok(mut jobs) = jobs().lock()
        && jobs.as_ref().is_some_and(|(current, _)| *current == id)
    {
        *jobs = None;
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_noquitlingo_mdictp0_NativeReader_probePipe(
    mut env: JNIEnv,
    _: JClass,
    fd: jint,
) -> jni::sys::jstring {
    let result =
        duplicate(fd).and_then(|file| crate::Dictionary::from_file(file, 1, Arc::default()));
    let message = match result {
        Err(e) => format!("PIPE REJECTED: {}", e),
        Ok(_) => "ERROR: non-seekable pipe accepted".into(),
    };
    match env.new_string(message) {
        Ok(s) => s.into_raw(),
        Err(_) => {
            let _ = env.throw_new("java/lang/IllegalStateException", "pipe response");
            std::ptr::null_mut()
        }
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_noquitlingo_mdictp0_NativeReader_run(
    mut env: JNIEnv,
    _: JClass,
    id: jlong,
    mdx: jint,
    mdd: jint,
    css: jint,
    query: JString,
    image: JString,
    audio: JString,
) -> jobjectArray {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(
        || -> crate::Result<crate::proof::ProofOutput> {
            let control = jobs()
                .lock()
                .map_err(|_| crate::error("read-failed", "job lock"))?
                .as_ref()
                .filter(|(current, _)| *current == id)
                .map(|(_, c)| c.clone())
                .ok_or_else(|| crate::error("cancelled", "retired proof"))?;
            control.checkpoint()?;
            let query: String = env
                .get_string(&query)
                .map_err(|_| crate::error("invalid-request", "query string"))?
                .into();
            let image: String = env
                .get_string(&image)
                .map_err(|_| crate::error("invalid-request", "image string"))?
                .into();
            let audio: String = env
                .get_string(&audio)
                .map_err(|_| crate::error("invalid-request", "audio string"))?
                .into();
            crate::proof::run_proof(
                duplicate(mdx)?,
                if mdd >= 0 {
                    Some(duplicate(mdd)?)
                } else {
                    None
                },
                if css >= 0 {
                    Some(duplicate(css)?)
                } else {
                    None
                },
                &[query],
                Some(&image),
                Some(&audio),
                control,
            )
        },
    ))
    .unwrap_or_else(|_| {
        Err(ReaderError {
            code: "native-panic",
            detail: "reader panic; discard proof".into(),
        })
    });

    let (json, image, audio) = match result {
        Ok(output) => (
            serde_json::to_string(&output.report).unwrap(),
            output.image,
            output.audio,
        ),
        Err(e) => (
            serde_json::json!({ "status":"error", "code":e.code, "detail":e.detail }).to_string(),
            None,
            None,
        ),
    };
    let converted = (|| -> jni::errors::Result<jobjectArray> {
        let array = env.new_object_array(3, "java/lang/Object", JObject::null())?;
        let json = env.new_string(json)?;
        env.set_object_array_element(&array, 0, json)?;
        if let Some(bytes) = image {
            let bytes = env.byte_array_from_slice(&bytes)?;
            env.set_object_array_element(&array, 1, bytes)?;
        }
        if let Some(bytes) = audio {
            let bytes = env.byte_array_from_slice(&bytes)?;
            env.set_object_array_element(&array, 2, bytes)?;
        }
        Ok(array.into_raw())
    })();
    match converted {
        Ok(array) => array,
        Err(_) => {
            let _ = env.throw_new(
                "java/lang/IllegalStateException",
                "proof response conversion failed",
            );
            std::ptr::null_mut()
        }
    }
}
