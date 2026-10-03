"""Project consumed interaction controls before guarded reader SQL transport.

The domain reducer reads only simplify-stage events. Keep their order, optional
stage values and malformed events; omit other well-formed events and unused
fields without hydrating them in the driver. No new history/lexical limit is
introduced. SQL/native JSON working memory remains a separate boundary.
"""

from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql.functions import FunctionElement

from app.db.types import AppJSON


class StudyInteractionControls(FunctionElement):
    type = AppJSON()
    inherit_cache = True


@compiles(StudyInteractionControls, "postgresql")
def _postgresql(element, compiler, **kwargs):
    source = compiler.process(next(iter(element.clauses)), **kwargs)
    return f"""(
      SELECT CASE WHEN jsonb_typeof(payload.value) = 'array' THEN
        (SELECT COALESCE(jsonb_agg(
          CASE WHEN jsonb_typeof(event.value) = 'object' THEN
            jsonb_build_object('action', 'simplify_stage') ||
              CASE WHEN event.value ? 'stage'
                THEN jsonb_build_object('stage', event.value -> 'stage')
                ELSE '{{}}'::jsonb END
            ELSE event.value END ORDER BY event.ordinal), '[]'::jsonb)
         FROM jsonb_array_elements(payload.value)
           WITH ORDINALITY AS event(value, ordinal)
         WHERE jsonb_typeof(event.value) <> 'object'
           OR event.value -> 'action' = '"simplify_stage"'::jsonb)
        ELSE payload.value END
      FROM (SELECT CAST({source} AS jsonb) AS value) AS payload
    )"""


@compiles(StudyInteractionControls, "sqlite")
def _sqlite(element, compiler, **kwargs):
    source = compiler.process(next(iter(element.clauses)), **kwargs)
    # -> keeps the stage's original JSON spelling: json_extract would convert
    # booleans to integers and round integers outside SQLite's 64-bit range.
    # SQLite may contain Python JSON's nonstandard NaN/Infinity. JSON1 would
    # silently turn NaN into null; leave nonstandard input to the existing owner.
    return f"""(
      SELECT CASE WHEN json_valid(payload.value) = 0 THEN payload.value
        WHEN json_type(payload.value) = 'array' THEN
        (SELECT json_group_array(json(piece)) FROM (
          SELECT CASE WHEN event.type = 'object' THEN
            CASE WHEN json_type(event.value, '$.stage') IS NULL
              THEN json_object('action', 'simplify_stage')
              ELSE json_object('action', 'simplify_stage',
                'stage', json(event.value -> '$.stage')) END
            WHEN event.type = 'array' THEN event.value
            WHEN event.type IN ('true', 'false', 'null') THEN event.type
            ELSE json_quote(event.value) END AS piece
          FROM json_each(payload.value) AS event
          WHERE CASE WHEN event.type = 'object'
            THEN json_extract(event.value, '$.action') = 'simplify_stage'
            ELSE 1 END
          ORDER BY CAST(event.key AS INTEGER)))
        ELSE payload.value END
      FROM (SELECT {source} AS value) AS payload
    )"""
