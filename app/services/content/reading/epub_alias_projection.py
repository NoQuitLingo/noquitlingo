"""SQL-only projection of alias controls consumed by study lookup equivalence.

The full alias owner also stores locator and diagnostic text for migration and
notes. Study lookup does not consume those fields: do not hydrate or charge them
as request data. Retain values/types, segment order and every resolution control;
this is not a new resolver, alias-inventory bound or permission check.
"""

from sqlalchemy import Boolean
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql.functions import FunctionElement

from app.db.types import AppJSON

_SEGMENT_FIELDS = (
    "source_id",
    "old_start",
    "old_end",
    "new_start",
    "new_total",
    "mapping_mode",
    "mapping_old_start",
    "mapping_old_end",
)


class LookupAliasControls(FunctionElement):
    type = AppJSON()
    inherit_cache = True


def _pg_fields(expression, fields):
    return ", ".join(f"'{key}', {expression} -> '{key}'" for key in fields)


@compiles(LookupAliasControls, "postgresql")
def _postgresql(element, compiler, **kwargs):
    clauses = tuple(element.clauses)
    source = compiler.process(clauses[0], **kwargs)
    selected = ", ".join(compiler.process(value, **kwargs) for value in clauses[1:])
    alias_filter = f"WHERE entry.key IN ({selected})" if selected else ""
    unmapped = "payload.value -> 'unmapped_source_ids'"
    if selected:
        unmapped = f"""CASE WHEN jsonb_typeof({unmapped}) = 'array' THEN
          (SELECT COALESCE(jsonb_agg(part.value ORDER BY part.ordinal), '[]'::jsonb)
           FROM jsonb_array_elements({unmapped}) WITH ORDINALITY AS part(value, ordinal)
           WHERE jsonb_typeof(part.value) <> 'string'
             OR part.value #>> '{{}}' IN ({selected})) ELSE {unmapped} END"""
    controls = _pg_fields("part.value", _SEGMENT_FIELDS)
    # Reconstruct containers inside SQL before the reader's existing raw-byte
    # preflight/data gate. CASE keeps malformed scalar/array values unchanged.
    return f"""(
      SELECT CASE WHEN jsonb_typeof(payload.value) = 'object' THEN
        jsonb_build_object(
          'schema_version', payload.value -> 'schema_version',
          'unmapped_source_ids', {unmapped},
          'aliases', CASE WHEN jsonb_typeof(payload.value -> 'aliases') = 'object' THEN
            (SELECT COALESCE(jsonb_object_agg(entry.key,
              CASE WHEN jsonb_typeof(entry.value) = 'object' THEN
                jsonb_build_object(
                  'default_source_id', entry.value -> 'default_source_id',
                  'segments', CASE WHEN jsonb_typeof(entry.value -> 'segments') = 'array' THEN
                    (SELECT COALESCE(jsonb_agg(
                      CASE WHEN jsonb_typeof(part.value) = 'object'
                        THEN jsonb_build_object({controls}) ELSE part.value END
                      ORDER BY part.ordinal), '[]'::jsonb)
                     FROM jsonb_array_elements(entry.value -> 'segments')
                       WITH ORDINALITY AS part(value, ordinal))
                    ELSE entry.value -> 'segments' END)
                ELSE entry.value END), '{{}}'::jsonb)
             FROM jsonb_each(payload.value -> 'aliases') AS entry(key, value)
             {alias_filter})
            ELSE payload.value -> 'aliases' END)
        ELSE payload.value END
      FROM (SELECT CAST({source} AS jsonb) AS value) AS payload
    )"""


def _sqlite_field(expression, key):
    # JSON1 extracts true/false as integers. Re-embed their JSON spelling so
    # Python's existing str()/int()/truthiness rules see the original types.
    path = f"'$.{key}'"
    kind = f"json_type({expression}, {path})"
    return (
        f"json(CASE WHEN {kind} IN ('true', 'false') THEN {kind} "
        f"ELSE json_quote(json_extract({expression}, {path})) END)"
    )


def _sqlite_raw(entry):
    return (
        f"CASE WHEN {entry}.type IN ('object', 'array') THEN {entry}.value "
        f"WHEN {entry}.type IN ('true', 'false', 'null') THEN {entry}.type "
        f"ELSE json_quote({entry}.value) END"
    )


@compiles(LookupAliasControls, "sqlite")
def _sqlite(element, compiler, **kwargs):
    clauses = tuple(element.clauses)
    source = compiler.process(clauses[0], **kwargs)
    selected = ", ".join(compiler.process(value, **kwargs) for value in clauses[1:])
    alias_filter = f"WHERE entry.key IN ({selected})" if selected else ""
    unmapped = _sqlite_field("payload.value", "unmapped_source_ids")
    if selected:
        unmapped = f"""json(CASE WHEN json_type(payload.value, '$.unmapped_source_ids') = 'array' THEN
          (SELECT json_group_array(json(piece)) FROM (
            SELECT {_sqlite_raw("part")} AS piece
            FROM json_each(payload.value, '$.unmapped_source_ids') AS part
            WHERE part.type <> 'text' OR part.value IN ({selected})
            ORDER BY CAST(part.key AS INTEGER))) ELSE {unmapped} END)"""
    controls = ", ".join(
        f"'{key}', {_sqlite_field('part.value', key)}" for key in _SEGMENT_FIELDS
    )
    return f"""(
      SELECT CASE WHEN json_type(payload.value) = 'object' THEN
        json_object(
          'schema_version', {_sqlite_field("payload.value", "schema_version")},
          'unmapped_source_ids', {unmapped},
          'aliases', json(CASE WHEN json_type(payload.value, '$.aliases') = 'object' THEN
            (SELECT json_group_object(entry.key, json(
              CASE WHEN entry.type = 'object' THEN
                json_object(
                  'default_source_id', {_sqlite_field("entry.value", "default_source_id")},
                  'segments', json(CASE WHEN json_type(entry.value, '$.segments') = 'array' THEN
                    (SELECT json_group_array(json(piece)) FROM (
                      SELECT CASE WHEN part.type = 'object'
                        THEN json_object({controls}) ELSE {_sqlite_raw("part")} END AS piece
                      FROM json_each(entry.value, '$.segments') AS part
                      ORDER BY CAST(part.key AS INTEGER)))
                    ELSE json_quote({_sqlite_field("entry.value", "segments")}) END))
                ELSE {_sqlite_raw("entry")} END))
             FROM json_each(payload.value, '$.aliases') AS entry {alias_filter})
            ELSE json_quote({_sqlite_field("payload.value", "aliases")}) END))
        ELSE payload.value END
      FROM (SELECT {source} AS value) AS payload
    )"""


class HasLookupAlias(FunctionElement):
    """Candidate filtering only; the existing resolver still decides equivalence."""

    type = Boolean()
    inherit_cache = True


@compiles(HasLookupAlias, "postgresql")
def _postgresql_has_alias(element, compiler, **kwargs):
    payload, source_id = (
        compiler.process(value, **kwargs) for value in element.clauses
    )
    # An uncorrelated key relation can be hashed once per query. jsonb_exists
    # against the nested aliases value reconstructed that large JSONB object
    # for every history row and hit the ordinary PostgreSQL statement deadline.
    return f"""({source_id} IN (
      SELECT entry.key FROM jsonb_object_keys(CASE
        WHEN jsonb_typeof(CAST({payload} AS jsonb) -> 'aliases') = 'object'
        THEN CAST({payload} AS jsonb) -> 'aliases' ELSE '{{}}'::jsonb END) AS entry(key)))"""


@compiles(HasLookupAlias, "sqlite")
def _sqlite_has_alias(element, compiler, **kwargs):
    payload, source_id = (
        compiler.process(value, **kwargs) for value in element.clauses
    )
    return f"""({source_id} IN (
      SELECT entry.key FROM json_each(CASE
        WHEN json_type({payload}, '$.aliases') = 'object'
        THEN json_extract({payload}, '$.aliases') ELSE '{{}}' END) AS entry))"""
