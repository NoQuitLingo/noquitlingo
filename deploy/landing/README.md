# Public website

The source, browser tests and release script for `lumoralingo.com` live in the
standalone **`lumoralingo-website`** repository (normally checked out next to
this repository). From this repo, use `cd ../lumoralingo-website`, then
`python build.py` to generate `dist/`. The website repository’s `deploy/README.md`
describes initial gateway setup, independent publishing and rollback.

The application at `app.lumoralingo.com` still uses this repository’s normal
self-host release process. App releases do not build, deploy or roll back the
public website. No website checkout is needed to build the application.
