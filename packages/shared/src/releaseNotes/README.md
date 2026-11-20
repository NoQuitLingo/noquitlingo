# Bundled release notes

Before packaging a user-facing release, add one entry at the top of
`releases.json`. Use a stable `id`, set the display version only for clients
that include the changes, and review a few plain-language highlights in each
supported UI locale. If platforms need different highlights for a release,
give them separate entries with nonoverlapping client versions.

Skip releases with nothing useful to announce. The apps bundle this file as
authored. Git history can help draft the notes, but it is never shipped as
release copy.
