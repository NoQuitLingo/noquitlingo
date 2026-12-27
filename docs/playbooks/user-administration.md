---
name: User Administration
description: Guide for managing users via the admin CLI, including creation, migration, and password management.
---

# User Administration

This skill covers user management operations using the `scripts/user_admin.py` CLI.

## First administrator

An interactive `sudo noquitlingo install` offers to create the first administrator.
Press Enter at the email prompt to skip. To finish later, run
`sudo noquitlingo setup-admin` on the server. From source, use the same command
against the intended backend database with `uv run python scripts/user_admin.py setup-admin`.

This works with public registration closed. It never promotes an existing user,
resets a password, or creates another administrator when one already exists.
[Email verification](environment-configuration.md#account-email-verification-resend)
is off by default: no mail service is needed to sign in. Setup does not mark
an email as verified or bypass an explicitly enabled verification policy.

## Admin CLI Usage

The script is located at `scripts/user_admin.py`.

Status markers must remain ASCII-safe: redirected Windows output can use GBK.
A decorative success glyph must not turn an already committed account change
into a nonzero exit. Verify the actual account state before retrying a command
that failed while printing its result; soft-disable preserves business records.

```bash
# List all users
uv run python scripts/user_admin.py list-users

# Create another user (when registration is closed)
uv run python scripts/user_admin.py create-user --email member@example.com --password 'CHOOSE-A-TEMPORARY-PASSWORD' --role user

# Migrate data from 'default_user' to a registered user
uv run python scripts/user_admin.py migrate-data --to-user-id 1 --dry-run  # Preview
uv run python scripts/user_admin.py migrate-data --to-user-id 1            # Execute

# Migrate data between users
uv run python scripts/user_admin.py migrate-data --from-user "2" --to-user-id 3

# Reset user password
uv run python scripts/user_admin.py set-password --user-id 1 --password 'CHOOSE-A-NEW-PASSWORD'

# Deactivate/Activate user
uv run python scripts/user_admin.py deactivate-user --user-id 2
uv run python scripts/user_admin.py activate-user --user-id 2
```

## Invite-only Mobile beta

For PostgreSQL, use the normal maintenance upgrade through
`61ea8832dcf0` before issuing codes. Managed local SQLite applies the equivalent
schema change at startup. The upgrade invalidates pending email-bound invites;
issue new codes for those testers. Existing accounts are unaffected.

For compatible Mobile and connected Desktop builds, configure the tester-facing App with
`ALLOW_REGISTRATION=false` and `AUTH_INVITE_SIGNUP_ENABLED=true`. For first-time
Apple/Google signup, also set `AUTH_SOCIAL_ALLOW_REGISTRATION=true` and configure
the [providers](provider-sign-in.md). Keep existing email verification and bot
protection settings. Invite mode exposes email signup in compatible Mobile and
connected Desktop builds; browser Web and older clients still see public signup
as closed. Local-Only Desktop does not use server signup.

On installed Self-host, edit `/opt/noquitlingo/shared/.env` and
[recreate App](environment-configuration.md#self-host-quoting-and-reload-semantics).
Keep both signup flags false to pause all new enrollment. Keeping the legacy
public flag false also prevents opening public signup on rollback. Neither
flag controls returning sign-in.

From the repository root on a dev backend (use the running App's database and
`SECRET_KEY`):

```bash
uv run python scripts/user_admin.py issue-invite
uv run python scripts/user_admin.py revoke-invite
```

On installed Self-host:

```bash
sudo noquitlingo compose exec -T app python /app/scripts/user_admin.py issue-invite
sudo noquitlingo compose exec app python /app/scripts/user_admin.py revoke-invite
```

Each issuance prints a new independent code; it doesn't send mail. Codes aren't
tied to an email: whoever has the code can use it once, so share it privately
with one tester. It expires after 72 hours by default (`--hours` accepts 1–168).
Testers paste it into the native invitation popup and stay on the Mobile
Sign in screen. They can select **Sign in with Apple** (including Hide My
Email), **Continue with Google**, or **Create account** to sign up by email,
depending on what the server offers. Going back from the email form keeps the
code for that server. If testers dismiss the popup or the server rejects the
code, **Enter your invitation code** opens it again. On connected Desktop,
choose **Create account** and enter the code in the signup form for the selected
server. Returning sign-in never spends a code.

The App stores only each code's keyed digest and expiration and deletes it in
the same transaction as the account and Terms record. `revoke-invite` prompts
for the original code without echoing it; revoking it doesn't disable an
account. Changing `SECRET_KEY` invalidates outstanding codes. After restoring
older SQL, keep signup closed until the database operator clears restored
pending invites: a snapshot can predate redemption or revocation.

## Permanent self-service account deletion

Web/Desktop Settings → Account and Mobile Settings → Account expose
**Delete account**. This is not logout, saved-profile removal, or Desktop
Local-Only profile deletion. A new command requires a fresh server-verified
account and its current password. The last active administrator cannot self-delete;
another administrator must exist first. Password failures use the account's
existing failed-attempt/temporary-lock fields.

### Server contract

- `POST /api/auth/account-deletion` takes `current_password` and a UUIDv4
  `request_id`. Derive the target from the signed access token, never a supplied
  user ID. An exact accepted-command retry returns its receipt.
- `POST /api/auth/account-deletion/status` returns only that signed credential's
  non-identifying deletion receipt. It deliberately accepts an expired, correctly
  signed access/refresh credential **only for status**; it grants no login, data
  access, cancellation, or new destructive command.
- Acceptance disables the account, sets `deleted_at`, increments `token_version`,
  and persists `account_deletions` atomically. The App-owned
  `AccountDeletions` module resumes pending work on startup and maintenance.
  HTTP 202 means accepted, not erasure completion.
- The worker releases imported memberships through publication-aware withdrawal
  and detaches exact avatar/Clip-audio references before child-first SQL erasure.
  Shared sources/publications and other accounts' references remain intact.
  Acquire all affected item locks before byte-object locks, then acquire all
  affected byte locks in object-ID order across the whole erasure transaction.
  Capture indirect Review Schedule roots before removing owner-bearing items.
- The reviewed inventory is `app/db/account_deletion_v1.py::ACCOUNT_TABLES`.
  It includes migration-only `user_goals` and `user_calibrations`; unknown
  owner-bearing tables fail cleanup closed rather than silently escaping erasure.
  JSON-owned plain-text imports have their text/unit representations scrubbed.
  Keep released V1 migration helpers frozen; future owner tables need a new
  migration/write-fence revision and an updated runtime deletion inventory.
- Legacy explanation/collocation/image caches have no author attribution.
  Deletion conservatively invalidates these **rebuildable shared caches**, including
  managed image references; it does not delete other accounts' learning records.
  Image cleanup deletes only the snapshotted cache rows whose references it
  released, not another account's concurrently published images.
- Keep a scrubbed User tombstone to prevent principal-ID reuse and reactivation.
  New registration can reuse the email but receives a different principal.
  Owner-write database triggers and the authenticated commit guard prevent late
  jobs from restoring account data or private derived-cache results. The supported
  runtime remains one App process; open registered voice/AUI sockets are closed.
- Preview diagnostics, known legacy private paths, and account-attributed
  transcription staging files are cleaned outside SQL. Failures leave a durable
  pending receipt for retry; do not turn it back into an active account. Symlinks,
  junctions, and paths outside the explicit private roots fail closed.

Schema: Alembic `a4f8d2c6e901`, Desktop SQLite revision 28. Fresh metadata schemas
install the same write fences. Apply the database migration before admitting this
backend version; a soft `deleted_at` flag alone is not the deletion protocol.

### Device cleanup

The shared AuthService captures backend, verified principal and saved-profile
namespace. It saves a request identity before HTTP and an accepted receipt before
device cleanup, so retries/restarts never need to save the password. A lost response
must not be reported as unchanged or as completed.

Successful deletion permanently retires the selected business-store namespace,
removes its pending operations/checkpoints and delegated bookmarks/preferences/
media state, revokes playback, clears its read/media caches, and forgets its saved
credentials and owner metadata. Other saved accounts and Local-Only namespaces
remain intact. Desktop requires the matching new preload/main erasure capabilities.
User-selected exported/linked files outside private app storage remain user files;
their private indexing metadata is forgotten, not their original bytes.

An ordinary 401/expired lease must never erase retained native data. Explicit
`auth.account.deleted` or signed deletion-status proof is a different terminal
outcome. An expired refresh credential may be kept as a scope-bound revocation-only
proof after ordinary credential expiry; it cannot authorize network business work.
The older browser extension already treats rejected refresh/account-unavailable
responses as terminal sign-out; this feature does not add an extension-side purge UI.

### Retention and release limits

Account deletion is not an instant physical wipe everywhere. Managed bytes become
collectible after the existing 30-day last-reference grace period, subject to other
references, leases, backlog and provider retries. Existing delivery tickets may
last up to five minutes. Scheduled backup retention defaults to 14 days but can
be overridden; manual/off-host copies and provider logs are separate operator
responsibilities. Offline/old clients may retain copies and need manual clearing.

Before production privacy claims, inventory configured backup/version/replication
policies, retained legacy migration originals and anonymous historical submissions.
Anonymous legacy `attempts`/`aui_inputs` cannot be attributed from their current
schema; they are not selectively purged as another user's account history.
Provider-side erasure is not implemented by a local SQL delete.

A backup restore must carry forward the latest deleted-account markers and replay
personal-data erasure **before traffic resumes**. Do not restore an older backup
over those markers and silently reactivate deleted accounts. This is an operator
restore gate, not an automatic guarantee of the existing backup script.

### Focused verification

- `uv run pytest tests/integration/test_account_deletion.py`; set the documented
  test-only PostgreSQL URL to qualify database fences/concurrent administrators.
- `uv run pytest tests/e2e/test_managed_audiobook_browser.py::test_account_deletion_preserves_shared_content_and_other_local_accounts -q`
  starts a real isolated local App/Web pair with throwaway accounts and shared
  uploaded content. Never run a destructive journey with a personal/admin account.
- Run the focused shared API/local-store, Web account-menu and Mobile account/
  download-owner suites plus affected typechecks. Native-device and packaged
  Electron UI qualification remain distinct from a Chromium journey.
