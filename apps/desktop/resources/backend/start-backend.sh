#!/usr/bin/env sh

if [ -n "$NOQUITLINGO_DESKTOP_BACKEND_CMD" ]; then
  sh -c "$NOQUITLINGO_DESKTOP_BACKEND_CMD"
  exit $?
fi

echo "[noquitlingo-desktop] No bundled backend executable found."
echo "[noquitlingo-desktop] Set NOQUITLINGO_DESKTOP_BACKEND_CMD or provide noquitlingo-backend."
exit 1
