from app.models.learning.learning_orm import SentenceLearningRecord, VocabLearningLog
from app.models.learning.review_orm import SentenceReviewItem
from app.models.learning.lexical_mastery_orm import UserMasteredLexicalItem


def _index_names(table) -> set[str]:
    return {index.name for index in table.indexes}


def test_unfamiliar_item_source_tables_have_recent_user_indexes():
    assert "idx_slr_user_updated" in _index_names(SentenceLearningRecord.__table__)
    assert "idx_sentence_review_user_enrolled" in _index_names(
        SentenceReviewItem.__table__
    )
    assert "idx_mastered_lexical_items_user" in _index_names(
        UserMasteredLexicalItem.__table__
    )

    vocab_index = next(
        index
        for index in VocabLearningLog.__table__.indexes
        if index.name == "idx_vocab_log_user_created_id"
    )
    assert [column.name for column in vocab_index.columns] == [
        "user_id",
        "created_at",
        "id",
    ]

    lookup_index = next(
        index
        for index in VocabLearningLog.__table__.indexes
        if index.name == "idx_vocab_log_user_last_lookup_id"
    )
    assert [column.name for column in lookup_index.columns] == [
        "user_id",
        "last_looked_up_at",
        "id",
    ]
