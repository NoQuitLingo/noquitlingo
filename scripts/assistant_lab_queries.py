"""Assistant Lab's two server tools use the signed-in learner's normal read APIs.

The live socket and provider-free tool check call the same dispatcher. No client-
supplied URL, user ID, model, or database credential is accepted.
"""
from datetime import date, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from app.models import assistant as m
from app.services.assistant.catalog import failure


async def query_learning_records(action, get):
    if isinstance(action, m.StudyTime):
        try:
            today = datetime.now(ZoneInfo(action.timezone)).date()
            start, end = date.fromisoformat(action.start_date), date.fromisoformat(action.end_date)
        except (ValueError, ZoneInfoNotFoundError):
            return failure('failed', 'invalid_arguments')
        if not start <= end <= today or (end-start).days > 30 or (today-start).days >= 365:
            return failure('failed', 'invalid_arguments')
        page = await get('/api/performance/study-time', {'days': max(7, (today-start).days+1), 'tz': action.timezone})
        if page.get('meta', {}).get('db_error'):
            return failure('failed', 'not_available')
        total = sum(int(row['total']) for row in page['daily'] if action.start_date <= row['date'] <= action.end_date)
        data = m.RecordedTime(name=action.name, recorded_seconds=total, coverage='recorded_activity_only',
                              target=m.Statistics(kind='statistics', start_date=action.start_date, end_date=action.end_date, timezone=action.timezone))
    elif isinstance(action, m.FindHighlight):
        page = await get('/api/review-workspace/entries', {'category':'reading', 'query':action.query.strip(), 'limit':8})
        entries = []
        for row in page['items']:
            if row['material_status'] != 'canonical' or row.get('sentence_index') is None or not row.get('revision') or not 0 < len(row['context']) <= 768:
                continue
            target = m.Passage(kind='passage', source_id=row['task']['unit_id'], revision=row['revision'], sentence_index=row['sentence_index'], quote=row['context'])
            entries.append(m.Evidence(term=row['text'][:768], target=target, provenance='saved_review'))
        partial = not page['complete'] or page.get('next_cursor') or len(entries) < page['total_count']
        data = m.SearchResult(name=action.name, entries=entries, coverage='partial' if partial else 'complete')
    else:
        return failure('unsupported', 'not_available')
    return m.Success(status='succeeded', data=data)


def bind_lab_queries(app, headers):
    # Dispatch only to the two fixed routes on this same ASGI app. User authentication
    # and data admission stay with their existing owners, including for desktop.
    async def execute(action, _user):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://localhost', headers=headers) as client:
            async def get(path, params):
                response = await client.get(path, params=params)
                response.raise_for_status()
                return response.json()
            return await query_learning_records(action, get)
    return execute
