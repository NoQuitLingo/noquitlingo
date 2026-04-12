from ._bootstrap import ensure_repo_root_on_path

ensure_repo_root_on_path()

from .app_factory import create_app

__all__ = ["create_app"]
