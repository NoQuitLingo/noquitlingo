"""Pure provider-to-wire projection shared by ordinary and managed readers.

Personal decorations, SQL and transport ownership belong to their callers.
Keep the explicit block field set stable: audio timing is not part of this
Reading/bundle projection even though ContentBlock accepts it.
"""

from app.models.content.content_schemas import ContentBlock

BUNDLE_BLOCK_FIELDS = (
    "type",
    "block_id",
    "anchor_id",
    "source_fragment",
    "page_index",
    "image_width",
    "image_height",
    "text",
    "sentences",
    "sentence_spans",
    "inline_spans",
    "semantic_role",
    "white_space",
    "first_line_indent_em",
    "text_align",
    "list_kind",
    "list_level",
    "list_index",
    "image_path",
    "alt",
    "caption",
    "level",
)


def build_core_bundle_payload(bundle, include_sentences: bool) -> dict:
    payload = {
        "id": bundle.id,
        "source_type": bundle.source_type.value
        if hasattr(bundle.source_type, "value")
        else str(bundle.source_type),
        "title": bundle.title,
        "full_text": bundle.full_text,
        "metadata": bundle.metadata,
        "highlights": [],
        "study_highlights": [],
        "blocks": [project_bundle_block(block) for block in bundle.blocks],
    }

    sentences = []
    if bundle.blocks:
        for block in bundle.blocks:
            if block.type.value == "paragraph" and block.sentences:
                for i, sentence in enumerate(block.sentences):
                    sentence_payload = {"index": len(sentences), "text": sentence}
                    if block.block_id:
                        sentence_payload.update(
                            {
                                "anchor_id": f"{bundle.id}#{block.block_id}:s{i}",
                                "block_id": block.block_id,
                                "block_sentence_index": i,
                            }
                        )
                    sentences.append(sentence_payload)
    else:
        for i, sentence in enumerate(getattr(bundle, "sentences", []) or []):
            text = (
                sentence if isinstance(sentence, str) else getattr(sentence, "text", "")
            )
            sentences.append({"index": i, "text": text})

    payload["sentence_count"] = len(sentences)
    if include_sentences:
        payload["sentences"] = sentences

    return payload


def project_bundle_block(block: ContentBlock) -> dict:
    projected = block.model_dump(mode="json", include=set(BUNDLE_BLOCK_FIELDS))
    return {field: projected[field] for field in BUNDLE_BLOCK_FIELDS}
