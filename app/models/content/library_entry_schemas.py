"""Account-scoped imported-library commands, independent of shared file objects."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


ImportedLibraryKind = Literal["reading", "comic", "audiobook"]


class LibraryEntryRemovalResponse(BaseModel):
    kind: ImportedLibraryKind
    item_id: str
    status: Literal["removed"] = "removed"
    removed_at: datetime
    learning_data_retained: Literal[True] = Field(default=True)
