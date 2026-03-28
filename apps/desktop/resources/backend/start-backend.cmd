@echo off
setlocal

if defined LUMORALINGO_DESKTOP_BACKEND_CMD (
  cmd /c "%LUMORALINGO_DESKTOP_BACKEND_CMD%"
  exit /b %ERRORLEVEL%
)

echo [lumoralingo-desktop] No bundled backend executable found.
echo [lumoralingo-desktop] Set LUMORALINGO_DESKTOP_BACKEND_CMD or provide lumoralingo-backend.exe.
exit /b 1
