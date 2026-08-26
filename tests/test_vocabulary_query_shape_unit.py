from pathlib import Path

from app.models.learning.learning_orm import VocabLearningLog


def test_vocab_learning_log_model_declares_user_word_created_index():
    index = next(
        (
            candidate
            for candidate in VocabLearningLog.__table__.indexes
            if candidate.name == "idx_vocab_log_user_word_created"
        ),
        None,
    )

    assert index is not None
    assert [column.name for column in index.columns] == [
        "user_id",
        "word",
        "created_at",
    ]


def test_vocab_word_queries_do_not_wrap_normalized_word_columns_in_lower():
    paths = [
        Path("app/services/learning/vocabulary_usage_pipeline.py"),
        Path("app/services/learning/vocabulary_service.py"),
        Path("app/services/learning/review_command_service.py"),
        Path("app/api/routers/learning/vocabulary.py"),
    ]
    combined = "\n".join(path.read_text(encoding="utf-8") for path in paths)

    assert "func.lower(VocabLearningLog.word)" not in combined
    assert "func.lower(UserMasteredLexicalItem.canonical_text)" not in combined
