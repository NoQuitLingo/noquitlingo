"""PyInstaller hook: load the private upstream DLL before any sqlite3 imports."""

import os
import sys

if os.name == "nt" and getattr(sys, "frozen", False):
    import ctypes

    # Keep the library handle alive. Windows resolves the driver's sqlite3.dll
    # import against this already loaded module, not the old build-machine DLL.
    _sqlite_runtime_library = ctypes.WinDLL(
        os.path.join(sys._MEIPASS, "sqlite-runtime", "sqlite3.dll")
    )
