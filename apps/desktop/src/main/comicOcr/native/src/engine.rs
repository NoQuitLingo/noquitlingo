use crate::{Failure, page::Page};
use image::RgbImage;
use oar_ocr_vl::{
    BackendCapabilities, BatchResult, DocParserProfile, Error, GenerationOptions, LayoutPageParser,
    LayoutSource, PaddleOcrVl, PpDocLayoutV4, RecognitionBackend, RecognitionTask,
    utils::parse_device,
};
use std::path::Path;

type Parser = LayoutPageParser<PpDocLayoutV4, ComicBackend<PaddleOcrVl>>;

pub fn load(vl: &Path, layout: &Path) -> Result<Parser, Error> {
    // OAR otherwise prefers an unverified shard index over the signed-off
    // single checkpoint. The host verifies only the pinned model files.
    if vl.join("model.safetensors.index.json").try_exists()?
        || !vl.join("model.safetensors").is_file()
        || !vl.join("chat_template.jinja").is_file()
    {
        return Err(Error::invalid_input("unexpected checkpoint layout"));
    }
    let device = parse_device("cpu")?;
    let detector = PpDocLayoutV4::from_dir(layout, device.clone())?;
    let recognizer = PaddleOcrVl::from_dir(vl, device)?;
    Ok(LayoutPageParser::new(detector, ComicBackend(recognizer)))
}

pub fn scan(
    parser: &LayoutPageParser<impl LayoutSource, impl RecognitionBackend>,
    image: &RgbImage,
) -> Result<Page, Failure> {
    let page = parser
        .parse_structure(image, &Default::default())
        .map_err(|_| Failure::InferenceFailed)?;
    Page::from_layout(image.dimensions(), page.layout_elements)
}

// Equivalent to PaddleX use_ocr_for_image_block=true. Artwork can contain
// dialogue even when DocLayout does not classify it as a text block.
pub const IMAGE_LABELS: [&str; 3] = ["image", "header_image", "footer_image"];

pub struct ComicBackend<B>(pub B);

// CPU attention scratch space grows quadratically in the patch count.
// Only limit oversized recognition crops on low-memory hosts. Detection and
// the region geometry always use the original pixels. Align with the model's
// 14px patches and 2x merge so the processor needn't resize the crop again.
fn recognition_crop(image: RgbImage) -> RgbImage {
    const BUDGET: u32 = 784 * 784;
    let (width, height) = image.dimensions();
    if width * height <= BUDGET || std::env::var_os("COMIC_OCR_COMPACT_CROPS").is_none() {
        return image;
    }
    let ratio = (f64::from(BUDGET) / f64::from(width * height)).sqrt();
    let size = |n: u32| ((f64::from(n) * ratio / 28.).floor().max(1.) as u32) * 28;
    image::imageops::resize(
        &image,
        size(width),
        size(height),
        image::imageops::FilterType::Lanczos3,
    )
}

impl<B: RecognitionBackend> RecognitionBackend for ComicBackend<B> {
    fn doc_parser_profile(&self) -> DocParserProfile {
        let mut profile = self.0.doc_parser_profile();
        profile.skip_auxiliary_regions = false;
        // Document-style merging associates the words from neighboring
        // speech bubbles with only the first box. Each tap needs its own crop.
        profile.merge_labels.clear();
        if let Some(labels) = &mut profile.merge_blocker_labels {
            labels.retain(|label| !IMAGE_LABELS.contains(&label.as_str()));
        }
        profile
    }

    fn recognition_task_for_label(
        &self,
        label: &str,
        suggested: Option<RecognitionTask>,
    ) -> Option<RecognitionTask> {
        if IMAGE_LABELS.contains(&label) {
            Some(RecognitionTask::Ocr)
        } else {
            self.0.recognition_task_for_label(label, suggested)
        }
    }

    fn recognize(
        &self,
        image: RgbImage,
        task: RecognitionTask,
        max_tokens: usize,
    ) -> Result<String, Error> {
        self.0.recognize(recognition_crop(image), task, max_tokens)
    }

    fn recognize_batch(
        &self,
        images: Vec<RgbImage>,
        tasks: &[RecognitionTask],
        max_tokens: usize,
    ) -> BatchResult<String> {
        self.0.recognize_batch(
            images.into_iter().map(recognition_crop).collect(),
            tasks,
            max_tokens,
        )
    }

    fn recognize_batch_with_options(
        &self,
        images: Vec<RgbImage>,
        tasks: &[RecognitionTask],
        options: &GenerationOptions,
    ) -> BatchResult<String> {
        self.0.recognize_batch_with_options(
            images.into_iter().map(recognition_crop).collect(),
            tasks,
            options,
        )
    }

    fn recommended_region_batch_size(&self) -> usize {
        self.0.recommended_region_batch_size()
    }

    fn mixed_task_batch_limit(&self, slots: usize) -> Option<usize> {
        self.0.mixed_task_batch_limit(slots)
    }

    fn recognition_batch_key(&self, image: &RgbImage, task: RecognitionTask) -> u64 {
        self.0.recognition_batch_key(image, task)
    }

    fn capabilities(&self) -> BackendCapabilities {
        self.0.capabilities()
    }

    fn postprocess_region_output(
        &self,
        label: &str,
        task: RecognitionTask,
        raw: &str,
    ) -> Option<String> {
        self.0.postprocess_region_output(label, task, raw)
    }
}
