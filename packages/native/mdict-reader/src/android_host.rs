//! Production Expo JNI binding over the shared descriptor-based mobile host.
use crate::{error, native_host};
use jni::{
    JNIEnv,
    objects::{JByteArray, JClass, JObject, JString},
    sys::{jint, jlong, jobjectArray},
};
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_localdictionaries_NativeReader_begin(
    _: JNIEnv,
    _: JClass,
) -> jlong {
    native_host::begin()
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_localdictionaries_NativeReader_cancel(
    _: JNIEnv,
    _: JClass,
    id: jlong,
) {
    native_host::cancel(id);
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_expo_modules_localdictionaries_NativeReader_finish(
    _: JNIEnv,
    _: JClass,
    id: jlong,
) {
    native_host::finish(id);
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
        let command: String = env
            .get_string(&command)
            .map_err(|_| error("invalid-request", "command"))?
            .into();
        native_host::execute(id, fd, &command)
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
        let size = env
            .get_array_length(&input)
            .map_err(|_| error("invalid-request", "audio"))?;
        if size < 0 || size as usize > crate::MAX_RESOURCE_BYTES {
            return Err(error("limit-exceeded", "audio input"));
        }
        let bytes = env
            .convert_byte_array(&input)
            .map_err(|_| error("read-failed", "audio"))?;
        native_host::speex(id, &bytes)
    }))
    .unwrap_or_else(|_| Err(error("worker-failed", "native panic")));
    response(&mut env, result)
}
fn response(env: &mut JNIEnv, result: native_host::Response) -> jobjectArray {
    let (json, bytes) = native_host::envelope(result);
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
