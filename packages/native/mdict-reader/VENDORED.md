# MDict dependency gate

The exact crates.io `mdictlib 0.2.8` archive was verified before vendoring:

- Registry: <https://crates.io/api/v1/crates/mdictlib/0.2.8>
- Archive SHA-256: `057225d3100242fb962d93c8c4a4967b07a8bc1903f33850792edf9c95eedf65`
- License: MIT; original copyright and license retained at `vendor/mdictlib/LICENSE`.
- Rust minimum: 1.97. P0 was built using 1.98.1.
- Exact transitive versions are committed in `Cargo.lock`.

## Patch boundaries

Container grammar, compression algorithms, protection handling and persistent-index format are upstream code, not a second MDict implementation.

1. `format/common/source.rs`: consume an owned regular read-only file, validate reliable length/seeking, use Unix positional reads, serialize Windows random-access reads, and instrument/cancel reads.
2. `mdx.rs`, `mdd.rs`, `core/mod.rs`: a narrow `from_owned_file` constructor; no URI-to-path guessing or source copying.
3. `source_control.rs`, `lib.rs`: cooperative cancellation and input counters.
4. `core/{keys,records,locator}.rs`: checkpoints for cached reads, cold key-block preparation, and before/after the bounded sort. Codecs/sort are not preempted internally.
5. `format/common/{crypto,encoding}.rs`: equivalent array-chunk iteration for Rust 1.98 Clippy compatibility. No algorithm changes or passcode bypass.

Windows `FileExt::seek_read` advances the shared file cursor. The helper owns its Windows file handles exclusively and serializes access. **Do not infer Unix pread semantics for Windows clones.** Android duplicates borrowed PFDs and uses true positional reads; original cursor preservation and ownership are asserted on the physical device.

## Technical selection, not universal approval

P0 qualifies this pinned wrapper for the matrix and limits in [README](README.md). It does not qualify arbitrary providers, protected dictionaries, every encoding, or every publisher layout. TLD exceeds the current finite locator row ceiling; wire the existing bounded persistent index before admitting it. Do not raise limits silently.

The build retains MIT/Apache/BSD/Unicode and other applicable notice text in [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES.md) and the test APK assets. The key codecs are:

| Package                | Locked version | Declared license                     |
| ---------------------- | -------------- | ------------------------------------ |
| mdictlib               | 0.2.8          | MIT                                  |
| lzokay (pure Rust LZO) | 2.0.1          | MIT                                  |
| miniz_oxide (zlib)     | 0.9.1          | MIT OR Zlib OR Apache-2.0            |
| encoding_rs            | 0.8.42         | (Apache-2.0 OR MIT) AND BSD-3-Clause |

There is no linked GPL system `liblzo`. Metadata review found no mandatory copyleft/unknown third-party license in the locked Windows/Android graphs; encoding_rs's WHATWG notice and Unicode data notices are retained. This technical review is **not legal clearance** for distributing user dictionaries or an audited production shipping SBOM.
