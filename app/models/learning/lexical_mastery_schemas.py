from typing import Literal

from pydantic import BaseModel


class LexicalMasteryRequest(BaseModel):
    text: str
    mastered: bool


class LexicalMasteryResponse(BaseModel):
    canonical_text: str
    item_type: Literal["word", "phrase"]
    mastered: bool
