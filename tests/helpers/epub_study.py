"""Test-only hydration of the production streaming study field interface."""

from io import BytesIO
import json

from app.services.content.reading.epub_study_projection import study_json_fields
from app.services.content_providers.epub.span_json import JsonWriter, Object


def decode_study(study, *, reading_state=False):
    output = BytesIO()
    with study_json_fields(study, reading_state=reading_state) as fields:
        JsonWriter(output, maximum=study.sizing.output_bytes).value(
            Object(fields.items())
        )
    return json.loads(output.getvalue())
