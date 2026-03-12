@echo off
setlocal

if defined NCE_DESKTOP_BACKEND_CMD (
  cmd /c "%NCE_DESKTOP_BACKEND_CMD%"
  exit /b %ERRORLEVEL%
)

echo [nce-desktop] No bundled backend executable found.
echo [nce-desktop] Set NCE_DESKTOP_BACKEND_CMD or provide nce-backend.exe.
exit /b 1
