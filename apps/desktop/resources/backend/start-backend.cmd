@echo off
setlocal

if defined LUMORALINGO_DESKTOP_BACKEND_CMD (
  cmd /c "%LUMORALINGO_DESKTOP_BACKEND_CMD%"
  exit /b %ERRORLEVEL%
)

echo [noquitlingo-desktop] No bundled backend executable found.
echo [noquitlingo-desktop] Set LUMORALINGO_DESKTOP_BACKEND_CMD or provide noquitlingo-backend.exe.
exit /b 1
