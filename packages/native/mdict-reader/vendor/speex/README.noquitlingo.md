# Vendored libspeex 1.2.1

Source: https://downloads.xiph.org/releases/speex/speex-1.2.1.tar.gz

Archive SHA-256: `4b44d4f2b38a370a2d98a78329fefc56a0cf93d1c1be70029217baae6628feea`.

The portable library C sources listed by upstream `libspeex/Makefile.am`, library
headers, public `include/speex/*.h`, AUTHORS and COPYING are retained verbatim.
No codec changes. CLI tools, tests, documentation, optional psychoacoustic/FFT
implementations and build-system files are not included.

`../../build.rs` compiles the portable floating-point implementation with Cargo
`cc`, generates the fixed-width type header into OUT_DIR and links it statically
into the existing reader library/helper. There is no Autoconf, bindgen, separate
shared codec, runtime download, SpeexDSP or FFmpeg dependency. The first-party
`../../native/speex_decoder.c` wrapper owns decoder/stereo state. Ogg framing and
CRC validation use the locked BSD-licensed `ogg` crate.

Upstream reference: https://github.com/xiph/speex/blob/Speex-1.2.1/src/speexdec.c

All copyright and BSD-style terms are in COPYING and original source headers;
`../../scripts/generate_notices.py` retains the notice in distributed native
notices. This does not grant rights to redistribute user dictionary recordings.
