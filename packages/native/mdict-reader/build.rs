use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=vendor/speex");
    println!("cargo:rerun-if-changed=native/speex_decoder.c");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(
        out.join("speex_config_types.h"),
        "#include <stdint.h>\ntypedef int16_t spx_int16_t;\ntypedef uint16_t spx_uint16_t;\ntypedef int32_t spx_int32_t;\ntypedef uint32_t spx_uint32_t;\n",
    ).unwrap();
    let mut build = cc::Build::new();
    build
        .include("vendor/speex/include")
        .include("vendor/speex/libspeex")
        .include(out)
        .define("FLOATING_POINT", None)
        .define("USE_ALLOCA", None)
        .define("EXPORT", "")
        .file("native/speex_decoder.c")
        .warnings(false);
    if env::var("CARGO_CFG_TARGET_FAMILY").unwrap() != "windows" {
        build.define("HAVE_ALLOCA_H", None);
        println!("cargo:rustc-link-lib=m");
    }
    let mut sources: Vec<_> = fs::read_dir("vendor/speex/libspeex")
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|e| e == "c"))
        .collect();
    sources.sort();
    build.files(sources).compile("dictionary_speex");
}
