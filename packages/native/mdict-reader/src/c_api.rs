//! C ABI for the trusted Apple host, not a publisher/JavaScript API.
use crate::{error, native_host};
use std::ptr;

#[repr(C)]
pub struct MdictResponse {
    pub json: *mut u8,
    pub json_len: usize,
    pub bytes: *mut u8,
    pub bytes_len: usize,
}
fn owned(bytes: Vec<u8>) -> (*mut u8, usize) {
    if bytes.is_empty() {
        return (ptr::null_mut(), 0);
    }
    let mut bytes = bytes.into_boxed_slice();
    let len = bytes.len();
    let ptr = bytes.as_mut_ptr();
    std::mem::forget(bytes);
    (ptr, len)
}
fn response(f: impl FnOnce() -> native_host::Response) -> MdictResponse {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f))
        .unwrap_or_else(|_| Err(error("worker-failed", "native panic")));
    let (json, bytes) = native_host::envelope(result);
    let (json, json_len) = owned(json.into_bytes());
    let (bytes, bytes_len) = owned(bytes.unwrap_or_default());
    MdictResponse {
        json,
        json_len,
        bytes,
        bytes_len,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn noquitlingo_mdict_begin() -> i64 {
    native_host::begin()
}
#[unsafe(no_mangle)]
pub extern "C" fn noquitlingo_mdict_cancel(id: i64) {
    native_host::cancel(id)
}
#[unsafe(no_mangle)]
pub extern "C" fn noquitlingo_mdict_finish(id: i64) {
    native_host::finish(id)
}
/// # Safety
/// `command` addresses `len` readable bytes; `fd` stays open until return.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn noquitlingo_mdict_run(
    id: i64,
    fd: i32,
    command: *const u8,
    len: usize,
) -> MdictResponse {
    response(|| {
        if command.is_null() || len == 0 || len > 65536 {
            return Err(error("invalid-request", "command"));
        }
        // SAFETY: the trusted caller owns a live buffer with the declared length.
        let bytes = unsafe { std::slice::from_raw_parts(command, len) };
        let command = std::str::from_utf8(bytes).map_err(|_| error("invalid-request", "utf8"))?;
        native_host::execute(id, fd, command)
    })
}
/// # Safety
/// `input` addresses `len` readable bytes until return.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn noquitlingo_mdict_speex(
    id: i64,
    input: *const u8,
    len: usize,
) -> MdictResponse {
    response(|| {
        if input.is_null() || len == 0 || len > crate::MAX_RESOURCE_BYTES {
            return Err(error("invalid-request", "audio"));
        }
        // SAFETY: the trusted caller owns a live buffer with the declared length.
        native_host::speex(id, unsafe { std::slice::from_raw_parts(input, len) })
    })
}
/// # Safety
/// Pass an unchanged response returned by this ABI exactly once; no other owner
/// may access its buffers after this call. Empty buffers use NULL and zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn noquitlingo_mdict_free(response: MdictResponse) {
    for (ptr, len) in [
        (response.json, response.json_len),
        (response.bytes, response.bytes_len),
    ] {
        if !ptr.is_null() {
            // SAFETY: owned() created these boxed slices with exactly this length.
            drop(unsafe { Box::from_raw(ptr::slice_from_raw_parts_mut(ptr, len)) });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_abi_returns_owned_errors_and_cancellation() {
        let id = noquitlingo_mdict_begin();
        assert_ne!(id, 0);
        let command = br#"{"operation":"check"}"#;
        noquitlingo_mdict_cancel(id);
        // No descriptor is accessed once the job is cancelled.
        let r = unsafe { noquitlingo_mdict_run(id, 0, command.as_ptr(), command.len()) };
        assert!(
            unsafe { std::str::from_utf8(std::slice::from_raw_parts(r.json, r.json_len)) }
                .unwrap()
                .contains("cancelled")
        );
        unsafe {
            noquitlingo_mdict_free(r);
        }
        noquitlingo_mdict_finish(id);
        let r = unsafe { noquitlingo_mdict_run(id, -1, ptr::null(), 65537) };
        assert!(!r.json.is_null());
        assert!(r.bytes.is_null());
        unsafe {
            noquitlingo_mdict_free(r);
        }
    }
}
