from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.learning.review_workspace_schemas import (
    ReviewWorkspaceBook,
    ReviewWorkspaceEntry,
    ReviewWorkspacePage,
    ReviewWorkspaceQuery,
    ReviewWorkspaceSource,
    ReviewWorkspaceTask,
    ReviewWorkspaceUnit,
)
from app.services.learning.review_workspace_service import (
    WorkspaceCursorChanged,
    browse_page,
    project_workspace,
)

router = APIRouter(prefix="/api/review-workspace", tags=["review-workspace"])
WorkspaceQuery = Annotated[ReviewWorkspaceQuery, Query()]
User = Annotated[str, Depends(get_current_user_id)]
Database = Annotated[AsyncSession, Depends(get_db)]


async def _page(view: str, query: ReviewWorkspaceQuery, user_id: str, db: AsyncSession):
    projection = await project_workspace(
        db, user_id, query.category, query.learning_language
    )
    try:
        return browse_page(
            projection, view=view, **query.model_dump(exclude={"category"})
        )
    except WorkspaceCursorChanged as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.get("/sources", response_model=ReviewWorkspacePage[ReviewWorkspaceSource])
async def sources(query: WorkspaceQuery, user_id: User, db: Database):
    return await _page("sources", query, user_id, db)


@router.get("/books", response_model=ReviewWorkspacePage[ReviewWorkspaceBook])
async def books(query: WorkspaceQuery, user_id: User, db: Database):
    return await _page("books", query, user_id, db)


@router.get("/units", response_model=ReviewWorkspacePage[ReviewWorkspaceUnit])
async def units(query: WorkspaceQuery, user_id: User, db: Database):
    return await _page("units", query, user_id, db)


@router.get("/entries", response_model=ReviewWorkspacePage[ReviewWorkspaceEntry])
async def entries(query: WorkspaceQuery, user_id: User, db: Database):
    return await _page("entries", query, user_id, db)


@router.get("/tasks", response_model=ReviewWorkspacePage[ReviewWorkspaceTask])
async def tasks(query: WorkspaceQuery, user_id: User, db: Database):
    return await _page("tasks", query, user_id, db)
