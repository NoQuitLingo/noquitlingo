# Synthetic feedback attachments

- `single.heic`: 96 × 64 RGB image from Pillow (left red, right blue), with a synthetic EXIF ImageDescription of `do-not-forward-metadata`. Encoded as one HEVC still with 64-pixel tiles using `pillow-heif==1.8.1` and quality 90.
- `multiple.heic`: two top-level HEVC stills (24 × 20 purple and 18 × 12 green), encoded with `append_images` and quality 90.

Both were generated from solid colors. Neither contains user images. The encoder is only for fixture generation; the tests use the checked-in bytes.
