@echo off
setlocal
set SCRIPT_DIR=%~dp0
set REPO_ROOT=%SCRIPT_DIR%..\..\..\..
pushd "%REPO_ROOT%"
uv run python scripts/desktop_sidecar_dictionary.py
set EXIT_CODE=%ERRORLEVEL%
popd
exit /b %EXIT_CODE%
