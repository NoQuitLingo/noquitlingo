"""Language columns for learning facts, not content metadata or preferences."""

from sqlalchemy import CheckConstraint, Text
from sqlalchemy.orm import mapped_column


def learning_language_column():
    # Only the remaining internal English producers may omit this value. An
    # explicitly resolved language always wins; even an explicit NULL must fail.
    # Never use a database default: raw writes must supply the identity.
    return mapped_column(Text().evaluates_none(), nullable=False, default="en")


def learning_language_check() -> CheckConstraint:
    # Release enablement is policy, not a schema enum.
    return CheckConstraint(
        "learning_language = trim(learning_language) "
        "AND length(learning_language) BETWEEN 2 AND 63 "
        "AND lower(learning_language) <> 'und'",
        name="ck_learning_language",
    )
