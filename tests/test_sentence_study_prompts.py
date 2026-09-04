from app.services.learning.sentence_study_prompts import (
    EXPLAIN_PROMPT_VERSION,
    EXPLAIN_PROMPTS,
    SIMPLIFY_PROMPTS,
)


def test_deep_prompt_is_language_neutral_and_forbids_preamble():
    prompt = EXPLAIN_PROMPTS["deep"]

    assert EXPLAIN_PROMPT_VERSION >= 6
    assert "{output_language}" in prompt
    assert "Write only in" in prompt
    assert "Do not begin with a greeting" in prompt
    assert "chinese" not in prompt.lower()


def test_default_phrase_prompt_forbids_preamble_and_starts_with_explanation():
    prompt = EXPLAIN_PROMPTS["default_phrase"]

    assert EXPLAIN_PROMPT_VERSION >= 6
    assert "Do not start with" in prompt
    assert "Sure" in prompt
    assert "Here is a breakdown" in prompt
    assert "The first line must start directly with the explanation" in prompt


def test_sentence_deep_prompt_uses_explicit_output_language():
    prompt = SIMPLIFY_PROMPTS["deep"]

    assert "{output_language}" in prompt
    assert "Write only in {output_language}" in prompt
    assert "Chinese" not in prompt
