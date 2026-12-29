use crate::{Failure, engine::IMAGE_LABELS};
use html5gum::{Token, Tokenizer};
use oar_ocr_vl::{BoundingBox, LayoutElement};
use serde::Serialize;

// Match PAGE_OCR_LIMITS in packages/shared/src/clientCache/resources/pageOcr.ts.
const MAX_REGIONS: usize = 4096;
const MAX_TEXT_CHARS: usize = 256 * 1024;

#[derive(Debug, Serialize)]
pub struct Page {
    width: u32,
    height: u32,
    regions: Vec<Region>,
}

#[derive(Debug, Serialize)]
struct Region {
    text: String,
    bbox: [f32; 4],
}

impl Page {
    pub fn from_layout(
        (width, height): (u32, u32),
        elements: Vec<LayoutElement>,
    ) -> Result<Self, Failure> {
        if elements.len() > MAX_REGIONS {
            return Err(Failure::ResultTooLarge);
        }
        let mut regions = Vec::new();
        let mut chars = 0;
        // OAR returns the elements in reading order, including unranked image
        // regions. Preserve this sequence and repeated speech in separate boxes.
        for element in &elements {
            let bbox = bounds(&element.bbox, width, height)?;
            let Some(raw) = element.text.as_deref() else {
                continue;
            };
            let label = element.label.as_deref().unwrap_or("");
            if duplicated_region(label, bbox, raw, &elements) {
                continue;
            }
            let text = match label {
                "table" | "html" | "formatted_text" => formatted_text(raw),
                _ => raw.trim().to_owned(),
            };
            if text.is_empty() {
                continue;
            }
            chars += text.encode_utf16().count();
            if chars > MAX_TEXT_CHARS {
                return Err(Failure::ResultTooLarge);
            }
            regions.push(Region { text, bbox });
        }
        Ok(Page {
            width,
            height,
            regions,
        })
    }
}

// Keep the smaller box when the artwork and its caption agree. When a
// detector crop cuts off a longer inscription, keep the complete reading
// instead. Never combine adjacent captions, including repeated dialogue.
fn duplicated_region(
    label: &str,
    [left, top, right, bottom]: [f32; 4],
    speech: &str,
    elements: &[LayoutElement],
) -> bool {
    let image = IMAGE_LABELS.contains(&label);
    elements.iter().any(|item| {
        let Some(text) = item.text.as_deref() else {
            return false;
        };
        if image == IMAGE_LABELS.contains(&item.label.as_deref().unwrap_or("")) {
            return false;
        }
        let bbox = &item.bbox;
        if image {
            return bbox.x_min() >= left
                && bbox.y_min() >= top
                && bbox.x_max() <= right
                && bbox.y_max() <= bottom
                && text.split_whitespace().eq(speech.split_whitespace());
        }
        bbox.x_min() <= left
            && bbox.y_min() <= top
            && bbox.x_max() >= right
            && bbox.y_max() >= bottom
            && clipped_prefix(speech, text)
    })
}

// Require a long, completely contained prefix. Allow a single word clipped
// by one letter at the edge of the crop. Do not fuzzy-match short dialogue.
fn clipped_prefix(crop: &str, full: &str) -> bool {
    let mut words = full.split_whitespace();
    let mut clipped = false;
    let mut count = 0;
    for token in crop.split_whitespace() {
        let Some(word) = words.next() else {
            return false;
        };
        if token != word {
            if clipped
                || token.chars().count() < 4
                || word
                    .strip_prefix(token)
                    .is_none_or(|rest| rest.chars().count() != 1)
            {
                return false;
            }
            clipped = true;
        }
        count += 1;
    }
    count >= 8 && words.next().is_some()
}

fn bounds(bbox: &BoundingBox, width: u32, height: u32) -> Result<[f32; 4], Failure> {
    if bbox.points.len() < 3
        || bbox
            .points
            .iter()
            .any(|p| !p.x.is_finite() || !p.y.is_finite())
    {
        return Err(Failure::InferenceFailed);
    }
    let x1 = bbox.x_min().max(0.0);
    let y1 = bbox.y_min().max(0.0);
    let x2 = bbox.x_max().min(width as f32);
    let y2 = bbox.y_max().min(height as f32);
    if x1 >= x2 || y1 >= y2 {
        return Err(Failure::InferenceFailed);
    }
    Ok([x1, y1, x2, y2])
}

// Keep table boundaries and decode entities once, as the server's Paddle
// normalizer does. Plain dialogue, including literal angle brackets, bypasses it.
fn formatted_text(source: &str) -> String {
    let mut text = String::new();
    let mut hidden = Vec::new();
    for token in Tokenizer::new(source).flatten() {
        let name = match token {
            Token::StartTag(tag) => {
                if matches!(
                    &tag.name[..],
                    b"script"
                        | b"style"
                        | b"template"
                        | b"noscript"
                        | b"iframe"
                        | b"object"
                        | b"svg"
                        | b"head"
                ) {
                    if !tag.self_closing {
                        hidden.push(tag.name);
                    }
                    continue;
                }
                tag.name
            }
            Token::EndTag(tag) => {
                if hidden.last() == Some(&tag.name) {
                    hidden.pop();
                    continue;
                }
                tag.name
            }
            Token::String(data) if hidden.is_empty() => {
                text.push_str(&String::from_utf8_lossy(&data));
                continue;
            }
            _ => continue,
        };
        if hidden.is_empty() {
            match &name[..] {
                b"td" | b"th" => text.push(' '),
                b"tr" | b"table" | b"caption" | b"p" | b"div" | b"li" | b"br" | b"h1" | b"h2"
                | b"h3" | b"h4" | b"h5" | b"h6" => text.push('\n'),
                _ => {}
            }
        }
    }
    text.lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}
