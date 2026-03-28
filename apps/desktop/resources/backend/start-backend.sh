#!/usr/bin/env sh

if [ -n "$LUMORALINGO_DESKTOP_BACKEND_CMD" ]; then
  sh -c "$LUMORALINGO_DESKTOP_BACKEND_CMD"
  exit $?
fi

echo "[lumoralingo-desktop] No bundled backend executable found."
echo "[lumoralingo-desktop] Set LUMORALINGO_DESKTOP_BACKEND_CMD or provide lumoralingo-backend."
exit 1
