#!/usr/bin/env sh

if [ -n "$LUMORALINGO_DESKTOP_BACKEND_CMD" ]; then
  sh -c "$LUMORALINGO_DESKTOP_BACKEND_CMD"
  exit $?
fi

echo "[noquitlingo-desktop] No bundled backend executable found."
echo "[noquitlingo-desktop] Set LUMORALINGO_DESKTOP_BACKEND_CMD or provide noquitlingo-backend."
exit 1
