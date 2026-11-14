from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from app.models.learning.contextual_lookup_schemas import ContextualLookupTurnRequest
from app.models.learning.sentence_study_schemas import SimplifyRequest
from app.services.learning.contextual_lookup_service import ContextualLookupService


def sentence_request(text):
    return {
        "learning_language": "en",
        "explanation_locale": "zh-CN",
        "context": {
            "version": 1,
            "target": {"kind": "sentence", "text": text, "stage": 2},
            "source": {
                "type": "epub",
                "id": "epub:book:chapter",
                "revision": "sha256:" + "a" * 64,
            },
            "selection": {"sentence": text, "sentence_index": 8},
            "scene": {
                "kind": "review",
                "snippets": [
                    {"text": "Previous sentence."},
                    {"text": "Following sentence."},
                ],
            },
        },
        "dictionary_source_ids": [],
        "question": "How do the two clauses relate?",
        "history": [],
    }


def test_sentence_target_preserves_case_and_long_text_without_widening_lexical_target():
    text = (
        "While Alice considers the evidence, "
        + "her colleagues examine the details, " * 9
        + "and Bob waits."
    )
    request = ContextualLookupTurnRequest.model_validate(sentence_request(text))
    assert request.context.target.text == text
    assert request.context.selection.sentence_index == 8
    assert request.context.source.revision == "sha256:" + "a" * 64
    payload = sentence_request(text)
    payload["context"]["target"]["kind"] = "lexical"
    with pytest.raises(ValidationError):
        ContextualLookupTurnRequest.model_validate(payload)
    payload = sentence_request("A complete sentence.")
    payload["context"]["target"]["key_word"] = "sentence"
    with pytest.raises(ValidationError):
        ContextualLookupTurnRequest.model_validate(payload)
    with pytest.raises(ValidationError):
        ContextualLookupTurnRequest.model_validate(sentence_request("x" * 1201))


@pytest.mark.asyncio
async def test_whole_sentence_follow_up_skips_dictionary_and_keeps_canonical_context():
    class Stream:
        def __aiter__(self):
            async def generate():
                yield SimpleNamespace(
                    choices=[
                        SimpleNamespace(
                            delta=SimpleNamespace(
                                content="The second clause gives the result."
                            )
                        )
                    ]
                )

            return generate()

    dictionary = SimpleNamespace(
        collect=AsyncMock(
            side_effect=AssertionError("sentence cannot be a dictionary entry")
        )
    )
    llm = SimpleNamespace(
        model_name="test",
        create_primary_chat_completion=AsyncMock(return_value=Stream()),
    )
    text = "Although Alice hesitated, Bob had already made up his mind."
    service = ContextualLookupService(llm=llm, evidence_provider=dictionary)
    events = [
        event
        async for event in service.stream_follow_up(
            ContextualLookupTurnRequest.model_validate(sentence_request(text))
        )
    ]
    assert events[-1] == {"type": "done"}
    dictionary.collect.assert_not_awaited()
    messages = llm.create_primary_chat_completion.await_args.kwargs["messages"]
    prompt = "\n".join(message["content"] for message in messages)
    assert text in prompt
    assert "sentence_index" in prompt and "Previous sentence." in prompt
    assert "complete target-language sentence" in messages[0]["content"].lower()


def test_review_simplification_requires_bounded_complete_context():
    request = dict(
        sentence="A complete sentence.",
        simplify_type="meaning",
        workflow="review",
        stage=4,
        learning_language="en",
        explanation_locale="zh-CN",
    )
    assert SimplifyRequest.model_validate(request).workflow == "review"
    with pytest.raises(ValidationError):
        SimplifyRequest.model_validate({**request, "prev_sentence": "x" * 1201})
