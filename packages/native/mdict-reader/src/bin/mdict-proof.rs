//! Trusted CLI proof: paths are chosen by the operator, not accepted from HTML.
use lumoralingo_mdict_reader::{Resources, SourceControl, open_scoped};
use std::path::PathBuf;
use std::sync::Arc;

fn main() {
    if let Err(e) = run() {
        eprintln!(
            "{}",
            serde_json::json!({ "status":"error", "code":e.code, "detail":e.detail })
        );
        std::process::exit(1);
    }
}
fn run() -> lumoralingo_mdict_reader::Result<()> {
    let mut args = std::env::args().skip(1);
    let mut values = std::collections::HashMap::new();
    let mut queries = Vec::new();
    while let Some(flag) = args.next() {
        if flag == "--query" {
            queries.push(args.next().unwrap_or_default());
        } else if [
            "--root",
            "--mdx",
            "--mdd",
            "--css",
            "--image",
            "--audio",
            "--sample-resources",
            "--save-media",
        ]
        .contains(&flag.as_str())
        {
            values.insert(flag, args.next().unwrap_or_default());
        } else {
            return Err(invalid(
                "unknown flag; use --root DIR --mdx NAME --query WORD [--mdd NAME --css NAME --image KEY --audio KEY]",
            ));
        }
    }
    let root = PathBuf::from(
        values
            .get("--root")
            .ok_or_else(|| invalid("--root required"))?,
    );
    let control = Arc::new(SourceControl::default());
    if let Some(sample) = values.get("--sample-resources") {
        let mdd = open_scoped(
            &root,
            values
                .get("--mdd")
                .ok_or_else(|| invalid("--mdd required"))?,
        )?;
        let len = mdd.metadata()?.len();
        let r = Resources::from_file(mdd, len, control)?;
        println!(
            "{}",
            serde_json::to_string_pretty(
                &r.sample_keys(sample.parse().map_err(|_| invalid("bad sample count"))?)?
            )
            .unwrap()
        );
        return Ok(());
    }
    let mdx = open_scoped(
        &root,
        values
            .get("--mdx")
            .ok_or_else(|| invalid("--mdx required"))?,
    )?;
    let mdd = values
        .get("--mdd")
        .map(|s| open_scoped(&root, s))
        .transpose()?;
    let css = values
        .get("--css")
        .map(|s| open_scoped(&root, s))
        .transpose()?;
    let output = lumoralingo_mdict_reader::proof::run_proof(
        mdx,
        mdd,
        css,
        &queries,
        values.get("--image").map(String::as_str),
        values.get("--audio").map(String::as_str),
        control,
    )?;
    // Optional bounded individual test assets, never originals or archive extraction.
    if let Some(destination) = values.get("--save-media") {
        // Outputs must be in an existing derived directory OUTSIDE the granted root.
        let destination = PathBuf::from(destination).canonicalize()?;
        if destination.starts_with(root.canonicalize()?) {
            return Err(invalid(
                "media outputs cannot be inside the original dictionary tree",
            ));
        }
        if let Some(image) = &output.image {
            std::fs::write(destination.join("proof-image.bin"), image)?;
        }
        if let Some(audio) = &output.audio {
            std::fs::write(destination.join("proof-audio.bin"), audio)?;
        }
    }
    println!("{}", serde_json::to_string_pretty(&output.report).unwrap());
    Ok(())
}
fn invalid(detail: &str) -> lumoralingo_mdict_reader::ReaderError {
    lumoralingo_mdict_reader::ReaderError {
        code: "invalid-request",
        detail: detail.into(),
    }
}
