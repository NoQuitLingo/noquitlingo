use super::*;
use engine::ComicBackend;
use oar_ocr_vl::{
    BoundingBox, DocParserProfile, Error, LayoutDetectionElement, LayoutElement, LayoutElementType,
    LayoutPageParser, RecognitionBackend, RecognitionTask, StaticLayout,
};
use serde_json::{json, to_value};

struct Recognizer;

impl RecognitionBackend for Recognizer {
    fn doc_parser_profile(&self) -> DocParserProfile {
        let mut profile = DocParserProfile::default();
        profile.merge_blocker_labels = Some(
            ["image", "header_image", "footer_image", "table", "seal"]
                .map(String::from)
                .to_vec(),
        );
        profile
    }

    fn recognize(&self, image: RgbImage, task: RecognitionTask, _: usize) -> Result<String, Error> {
        assert_eq!(task, RecognitionTask::Ocr);
        match image.width() {
            12 => Ok("HELLO".into()),
            33 => Ok("AGAIN".into()),
            _ => Err(Error::invalid_input("unexpected crop")),
        }
    }
}

fn block(label: &str, [left, top, right, bottom]: [f32; 4]) -> LayoutDetectionElement {
    LayoutDetectionElement {
        bbox: BoundingBox::from_coords(left, top, right, bottom),
        element_type: label.to_string(),
        score: 0.9,
    }
}

#[test]
fn retains_dialogue_in_artwork_and_identical_captions_in_detector_order() {
    for label in ["image", "header_image", "footer_image"] {
        // Without the merge-profile override the adjacent caption crops would
        // be queued as one because the intermediate artwork was excluded.
        let layout = StaticLayout::new(vec![
            block("text", [5., 40., 17., 48.]),
            block(label, [22., 10., 55., 20.]),
            block("text", [19., 40., 31., 48.]),
        ]);
        let parser = LayoutPageParser::new(layout, ComicBackend(Recognizer));
        let page = engine::scan(&parser, &RgbImage::new(64, 72)).unwrap();
        assert_eq!(
            to_value(page).unwrap(),
            json!({
                "width":64, "height":72, "regions":[
                    {"text":"HELLO","bbox":[5.0,40.0,17.0,48.0]},
                    {"text":"AGAIN","bbox":[22.0,10.0,55.0,20.0]},
                    {"text":"HELLO","bbox":[19.0,40.0,31.0,48.0]}
                ]
            })
        );
    }
}

fn element(label: &str, text: &str) -> LayoutElement {
    LayoutElement::new(
        BoundingBox::from_coords(-2., 2., 24., 18.),
        LayoutElementType::Text,
        0.95,
    )
    .with_label(label)
    .with_text(text)
}

#[test]
fn clips_geometry_and_only_extracts_markup_from_formatted_blocks() {
    let result = Page::from_layout((20, 16), vec![
        element("text", "  A < B & <word>  "),
        element("table", "<table><tr><td>one</td><td>&lt;two&gt;</td></tr><tr><td><script>hidden</script>&amp;amp;</td></tr></table>"),
        element("image", " \n "),
    ]).unwrap();
    assert_eq!(
        to_value(result).unwrap()["regions"],
        json!([
            {"text":"A < B & <word>", "bbox":[0.0,2.0,20.0,16.0]},
            {"text":"one <two>\n&amp;", "bbox":[0.0,2.0,20.0,16.0]}
        ])
    );
}

#[test]
fn failed_recognition_and_invalid_geometry_are_never_blank_successes() {
    let layout = StaticLayout::new(vec![block("image", [1., 4., 11., 12.])]);
    let parser = LayoutPageParser::new(layout, ComicBackend(Recognizer));
    assert_eq!(
        engine::scan(&parser, &RgbImage::new(20, 20)).unwrap_err(),
        Failure::InferenceFailed
    );
    let mut bad = element("text", "bad box");
    bad.bbox.points[1].y = f32::NAN;
    assert_eq!(
        Page::from_layout((20, 16), vec![bad]).unwrap_err(),
        Failure::InferenceFailed
    );
    let large = element("text", &"🚲".repeat(128 * 1024 + 1));
    assert_eq!(
        Page::from_layout((20, 16), vec![large]).unwrap_err(),
        Failure::ResultTooLarge
    );
}

#[test]
fn serial_pipe_recovers_after_bad_image_and_rejects_broken_frames() {
    let mut png = Cursor::new(vec![]);
    RgbImage::new(11, 7)
        .write_to(&mut png, ImageFormat::Png)
        .unwrap();
    let mut input = Vec::new();
    for frame in [
        png.get_ref().as_slice(),
        b"garbage",
        png.get_ref().as_slice(),
    ] {
        input.extend((frame.len() as u32).to_le_bytes());
        input.extend(frame);
    }
    input.extend(u32::MAX.to_le_bytes());
    let mut output = Vec::new();
    serve(&input[..], &mut output, |img| {
        Page::from_layout(img.dimensions(), vec![])
    })
    .unwrap();
    let replies = std::str::from_utf8(&output)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .collect::<Vec<_>>();
    let blank = json!({"width":11,"height":7,"regions":[]});
    assert_eq!(
        replies,
        vec![
            blank.clone(),
            json!({"error":"invalid_image"}),
            blank,
            json!({"error":"invalid_frame"})
        ]
    );
    for truncated in [&[7, 0][..], &[7, 0, 0, 0, 1]] {
        let mut out = Vec::new();
        serve(truncated, &mut out, |_| panic!("unexpected scan")).unwrap();
        assert_eq!(out, b"{\"error\":\"invalid_frame\"}\n");
    }
}

#[test]
fn keeps_tight_dialogue_box_and_distinct_repeated_speech() {
    let mut artwork = element("image", "GOOD\nMORNING!");
    artwork.bbox = BoundingBox::from_coords(22., 19., 651., 465.);
    let mut speech = element("text", "GOOD MORNING!");
    speech.bbox = BoundingBox::from_coords(171., 111., 499., 161.);
    let mut other = artwork.clone();
    other.bbox = BoundingBox::from_coords(75., 471., 450., 505.);
    let result = Page::from_layout((672, 512), vec![artwork, speech, other]).unwrap();
    assert_eq!(
        to_value(result).unwrap()["regions"],
        json!([
            {"text":"GOOD MORNING!", "bbox":[171.0,111.0,499.0,161.0]},
            {"text":"GOOD\nMORNING!", "bbox":[75.0,471.0,450.0,505.0]}
        ])
    );
}

#[test]
fn complete_inscription_survives_a_partial_nested_crop() {
    let full = "The grand prize for the best potion in town\nMarket square, midday";
    let mut sign = element("image", full);
    sign.bbox = BoundingBox::from_coords(0., 0., 400., 600.);
    let crop = element("text", "The grand priz for the best potion in town");
    let result = Page::from_layout(
        (400, 600),
        vec![sign, crop, element("text", "The grand prize")],
    )
    .unwrap();
    let rows = &to_value(result).unwrap()["regions"];
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[0]["text"], full);
    assert_eq!(rows[1]["text"], "The grand prize");
}
