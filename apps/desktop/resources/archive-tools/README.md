Place packaged 7-Zip-compatible fallback binaries here before shipping desktop CBR/RAR out-of-box support.

Expected runtime filenames:

- Windows: `7z.exe` or `7za.exe`
- macOS/Linux: `7zz`, `7z`, or `7za`

The desktop shell injects the first existing file as `COMIC_ARCHIVE_BUNDLED_TOOL`, after user/system archive tools in backend resolver order.
