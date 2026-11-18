"""Revision-bound, content-free PDF lookup evidence shared by index and API."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

PDF_TREE_MAX_NODES = 4096
PDF_TREE_MAX_DEPTH = 16
PDF_TREE_MAX_POLICY_BYTES = 256 * 1024

PdfObjectRef = tuple[
    Annotated[int, Field(strict=True, ge=1, le=2**31 - 1)],
    Annotated[int, Field(strict=True, ge=0, le=65535)],
]


class PdfPageTreeNode(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)

    ref: PdfObjectRef
    count: int = Field(strict=True, ge=1, le=PDF_TREE_MAX_NODES)
    kids: list[PdfPageTreeNode] | None = Field(
        default=None, min_length=1, max_length=PDF_TREE_MAX_NODES
    )

    @model_validator(mode="after")
    def check_count(self) -> PdfPageTreeNode:
        expected = sum(kid.count for kid in self.kids) if self.kids else 1
        if self.count != expected:
            raise ValueError("PDF page-tree count mismatch")
        return self


class PdfVerifiedFlatLoadPolicy(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)

    version: Literal[1] = 1
    mode: Literal["verified_flat_direct"] = "verified_flat_direct"
    page_count: int = Field(strict=True, gt=0)

    def as_dict(self) -> dict[str, Any]:
        return self.model_dump(mode="json", exclude_none=True)


class PdfVerifiedTreeLoadPolicy(BaseModel):
    model_config = ConfigDict(extra="ignore", frozen=True)

    version: Literal[2] = 2
    mode: Literal["verified_tree_direct"] = "verified_tree_direct"
    page_count: int = Field(strict=True, gt=0, le=PDF_TREE_MAX_NODES)
    root: PdfPageTreeNode

    @model_validator(mode="before")
    @classmethod
    def check_budget(cls, value: Any) -> Any:
        # Bound work before Pydantic descends into the recursive node model.
        if isinstance(value, cls):
            return value
        if not isinstance(value, Mapping):
            raise ValueError("PDF page-tree policy must be an object")
        stack = [(value.get("root"), 0)]
        seen: set[int] = set()
        while stack:
            node, depth = stack.pop()
            if isinstance(node, PdfPageTreeNode):
                kids = node.kids
            elif isinstance(node, Mapping):
                kids = node.get("kids")
            else:
                raise ValueError("PDF page-tree node must be an object")
            if (
                id(node) in seen
                or len(seen) >= PDF_TREE_MAX_NODES
                or depth > PDF_TREE_MAX_DEPTH
            ):
                raise ValueError("PDF page-tree budget exceeded or cycle")
            seen.add(id(node))
            if kids is not None:
                if (
                    not isinstance(kids, list)
                    or not 1 <= len(kids) <= PDF_TREE_MAX_NODES
                ):
                    raise ValueError("PDF page-tree children invalid")
                stack.extend((kid, depth + 1) for kid in kids)
        return value

    @model_validator(mode="after")
    def check_tree(self) -> PdfVerifiedTreeLoadPolicy:
        if not self.root.kids or self.root.count != self.page_count:
            raise ValueError("PDF page-tree root/count mismatch")
        refs: set[PdfObjectRef] = set()
        stack = [self.root]
        while stack:
            node = stack.pop()
            if node.ref in refs:
                raise ValueError("PDF page-tree duplicate reference")
            refs.add(node.ref)
            stack.extend(node.kids or [])
        if (
            len(json.dumps(self.as_dict(), separators=(",", ":")))
            > PDF_TREE_MAX_POLICY_BYTES
        ):
            raise ValueError("PDF page-tree proof exceeds byte budget")
        return self

    def as_dict(self) -> dict[str, Any]:
        return self.model_dump(mode="json", exclude_none=True)


PdfLoadPolicy = PdfVerifiedFlatLoadPolicy | PdfVerifiedTreeLoadPolicy
