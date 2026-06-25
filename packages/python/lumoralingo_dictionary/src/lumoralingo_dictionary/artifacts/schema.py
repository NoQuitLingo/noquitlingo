from __future__ import annotations

import sqlite3


ARTIFACT_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY,
  word TEXT NOT NULL,
  word_lower TEXT NOT NULL,
  entry_key TEXT,
  redirect_to TEXT,
  source_record_hash TEXT NOT NULL,
  source_ref TEXT
);

CREATE INDEX IF NOT EXISTS idx_entries_word_lower ON entries(word_lower);

CREATE TABLE IF NOT EXISTS lookup_keys (
  key TEXT NOT NULL,
  key_lower TEXT NOT NULL,
  entry_id INTEGER NOT NULL,
  relation TEXT NOT NULL,
  FOREIGN KEY(entry_id) REFERENCES entries(id)
);

CREATE INDEX IF NOT EXISTS idx_lookup_keys_key_lower ON lookup_keys(key_lower);

CREATE TABLE IF NOT EXISTS resources (
  path TEXT NOT NULL PRIMARY KEY,
  media_type TEXT NOT NULL,
  content BLOB NOT NULL,
  content_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS materialized_entries (
  entry_id INTEGER NOT NULL,
  payload_json BLOB NOT NULL,
  payload_size_bytes INTEGER NOT NULL,
  schema_version TEXT NOT NULL,
  compiler_version TEXT NOT NULL,
  source_record_hash TEXT NOT NULL,
  coverage_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(entry_id)
);

CREATE TABLE IF NOT EXISTS materialized_html_entries (
  entry_id INTEGER NOT NULL,
  html BLOB NOT NULL,
  html_size_bytes INTEGER NOT NULL,
  compiler_version TEXT NOT NULL,
  source_record_hash TEXT NOT NULL,
  coverage_json TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY(entry_id),
  FOREIGN KEY(entry_id) REFERENCES entries(id)
);

CREATE TABLE IF NOT EXISTS import_errors (
  id INTEGER PRIMARY KEY,
  word TEXT,
  source_ref TEXT,
  stage TEXT NOT NULL,
  message TEXT NOT NULL,
  detail_json TEXT,
  created_at TEXT NOT NULL
);
"""


def initialize_artifact_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(ARTIFACT_SCHEMA_SQL)
