from app.language_core import segment_sentences
from app.language_core.material import material_language, restrict_learning
import hashlib
from typing import Any, List
from app.models.content.content_schemas import (
    ContentBundle,
    ContentSentence,
    SourceType,
)
from app.services.content_providers.base import BaseContentProvider


class PlainTextProvider(BaseContentProvider):
    """
    Provider for direct text input.
    """

    @property
    def source_type(self) -> SourceType:
        return SourceType.PLAIN_TEXT

    def get_capabilities(self) -> dict[str, bool]:
        return {
            "has_catalog": False,
            "has_units": False,
            "has_text": True,
            "has_segments": True,
            "has_audio": False,
            "has_images": False,
            "has_timeline": False,
            "has_region_alignment": False,
            "supports_tts_fallback": True,
            "supports_highlight": True,
            "supports_sentence_study": True,
        }

    def _extract_sentences(self, text: str) -> List[str]:
        return [" ".join(span.text.split()) for span in segment_sentences(text)]

    async def fetch(self, **kwargs: Any) -> ContentBundle:
        """
        Process raw text.
        """
        text = kwargs.get("text", "")
        title = kwargs.get("title", "Untitled Text")

        sentences = self._extract_sentences(text)
        content_sentences = [ContentSentence(text=s) for s in sentences]

        # Hash text for ID
        text_hash = hashlib.md5(text.encode("utf-8")).hexdigest()

        language = material_language(text_hash, text=text)
        return ContentBundle(
            language=language["content_language"],
            id=f"text:{text_hash[:10]}",
            source_type=SourceType.PLAIN_TEXT,
            title=title,
            sentences=content_sentences,
            full_text=text,
            metadata=restrict_learning(
                {**language, "capabilities": self.get_capabilities()}
            ),
        )
