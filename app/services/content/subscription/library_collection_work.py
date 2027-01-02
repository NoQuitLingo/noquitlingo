"""Call bounds shared by library previews and offline policy readiness checks."""

LIBRARY_WORKFLOW = "library_collections"
MAX_PREVIEW_BOOKS = 300
ASSIGNMENT_BATCH_SIZE = 80
TAXONOMY_MAX_OUTPUT_TOKENS = 12_000
ASSIGNMENT_MAX_OUTPUT_TOKENS = 4_000
EMPTY_CONTENT_RETRIES = 1


def preview_output_limits(item_count: int) -> tuple[int, ...]:
    """One taxonomy, one possible repair, and independent primary/review passes."""
    if not 1 <= item_count <= MAX_PREVIEW_BOOKS:
        raise ValueError("Invalid library preview size")
    batches = (item_count + ASSIGNMENT_BATCH_SIZE - 1) // ASSIGNMENT_BATCH_SIZE
    taxonomy = (TAXONOMY_MAX_OUTPUT_TOKENS,) * 2
    assignments = (ASSIGNMENT_MAX_OUTPUT_TOKENS,) * (2 * batches)
    return taxonomy + assignments
