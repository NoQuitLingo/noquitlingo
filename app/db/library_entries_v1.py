"""Frozen data conversion for Alembic/SQLite Library Entry revision 1.

Do not change this conversion when runtime admission evolves. Later changes need
another migration. It never selects an account for unassigned operator content,
changes a content/unit identity, or modifies upload/learning history.
"""

BACKFILL_LIBRARY_ENTRIES_V1 = """
WITH imported_items AS (
    SELECT i.id, i.owner_user_id, i.created_at, i.updated_at
    FROM source_items i
    JOIN content_sources s ON s.id = i.source_db_id
    WHERE (s.source_id = 'builtin:reading:local' AND s.source_type = 'reading'
           AND i.item_type = 'book'
           AND lower(COALESCE(i.detail_json ->> 'source_format', '')) <> 'plain_text')
       OR (s.source_id = 'builtin:visual-reading:local'
           AND s.source_type = 'visual-reading' AND i.item_type = 'comic_book')
       OR (s.source_id = 'builtin:audiobook:local' AND s.source_type = 'audiobook'
           AND i.item_type = 'audiobook_book')
), evidence AS (
    SELECT owner_user_id AS user_id, id AS source_item_id, 1 AS active,
           created_at, updated_at
    FROM imported_items
    WHERE owner_user_id IS NOT NULL AND trim(owner_user_id) <> ''
    UNION ALL
    SELECT c.user_id, i.id, CASE WHEN a.status = 'ready' THEN 1 ELSE 0 END,
           c.created_at,
           CASE WHEN a.updated_at > c.updated_at THEN a.updated_at
                ELSE c.updated_at END
    FROM content_upload_claims c
    JOIN content_upload_assets a ON a.id = c.asset_id
    JOIN imported_items i ON i.id = a.source_item_id
    WHERE trim(c.user_id) <> ''
), grouped AS (
    SELECT user_id, source_item_id, MAX(active) AS active,
           MIN(created_at) AS created_at, MAX(updated_at) AS updated_at
    FROM evidence
    GROUP BY user_id, source_item_id
)
INSERT INTO library_entries
    (user_id, source_item_id, status, removed_at, created_at, updated_at)
SELECT user_id, source_item_id,
       CASE WHEN active = 1 THEN 'active' ELSE 'removed' END,
       CASE WHEN active = 1 THEN NULL ELSE updated_at END,
       created_at, updated_at
FROM grouped
WHERE NOT EXISTS (
    SELECT 1 FROM library_entries e
    WHERE e.user_id = grouped.user_id AND e.source_item_id = grouped.source_item_id
)
"""
