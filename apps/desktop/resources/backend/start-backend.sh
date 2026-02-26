#!/usr/bin/env sh

if [ -n "$NCE_DESKTOP_BACKEND_CMD" ]; then
  sh -c "$NCE_DESKTOP_BACKEND_CMD"
  exit $?
fi

echo "[nce-desktop] No bundled backend executable found."
echo "[nce-desktop] Set NCE_DESKTOP_BACKEND_CMD or provide nce-backend."
exit 1
