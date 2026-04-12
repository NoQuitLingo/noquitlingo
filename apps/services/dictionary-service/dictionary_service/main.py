from ._bootstrap import ensure_repo_root_on_path

ensure_repo_root_on_path()

from .app_factory import create_app


app = create_app()
