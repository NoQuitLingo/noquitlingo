"""Offline source importers for dictionary artifact builds."""

from .mdict import MDictImportDependencyError, iter_mdd_items, iter_mdx_items

__all__ = ["MDictImportDependencyError", "iter_mdd_items", "iter_mdx_items"]
