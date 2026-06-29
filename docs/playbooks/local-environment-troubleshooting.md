# Local Environment Troubleshooting Playbook

Use this playbook for host machine and local toolchain failures that are not caused by application code. Good examples include kernel limits, file watcher state, temp build directories, daemon state, local cache corruption, permissions, Docker/ADB/Watchman service state, and other machine-level setup issues.

Keep new entries concise and structured:

- Symptom: exact error text or command behavior.
- Scope: when this fix applies and when it does not.
- Root cause: the local environment condition behind the failure.
- Fix: copyable commands where possible.
- Verification: commands or observations that prove the fix is active.

## Linux Watchman inotify limit exhausted during local EAS Gradle builds

### Symptom

Local EAS or Gradle Android build fails while Metro builds the bundle:

```text
[RUN_GRADLEW] metro-file-map: Watchman crawl failed. Retrying once with node crawler.
[RUN_GRADLEW] Usually this happens when watchman isn't running. Create an empty `.watchmanconfig` file in your project's root folder or initialize a git or hg repository in your project.
[RUN_GRADLEW] Error: Watchman error: A non-recoverable condition has triggered.
[RUN_GRADLEW] opendir(/tmp/.../eas-build-local-nodejs/.../build/app) -> The user limit on the total number of inotify watches was reached; increase the fs.inotify.max_user_watches sysctl
```

Watchman may keep returning the same poison-state error until the underlying limit is fixed and the Watchman server is restarted.

### Scope

This fix applies when the log explicitly mentions `fs.inotify.max_user_watches`, `max_user_instances`, `max_queued_events`, or the Linux inotify watch limit.

Do not treat this as an app dependency, Metro config, or React Native code problem. It is a host OS limit.

### Root Cause

Linux host inotify limits are too low for the temporary local EAS/Metro build tree. Local Expo builds can create a large file graph under `/tmp/.../eas-build-local-nodejs/...`, and Watchman fails once the per-user watch limit is exhausted.

### Fix

Raise host inotify limits, reload sysctl config, then reset Watchman state:

```bash
cat <<'EOF' | sudo tee /etc/sysctl.d/90-expo-watchman.conf
fs.inotify.max_user_watches=1048576
fs.inotify.max_user_instances=2048
fs.inotify.max_queued_events=32768
EOF

sudo sysctl --system

watchman watch-del-all || true
watchman shutdown-server || true
```

### Verification

Confirm the applied values before rerunning the Expo/EAS build:

```bash
sysctl fs.inotify.max_user_watches
sysctl fs.inotify.max_user_instances
sysctl fs.inotify.max_queued_events
```

Expected values:

```text
fs.inotify.max_user_watches = 1048576
fs.inotify.max_user_instances = 2048
fs.inotify.max_queued_events = 32768
```

Then rerun the build command that failed.

### Notes

- This requires `sudo` because it changes host kernel settings.
- Do not commit `/etc/sysctl.d/90-expo-watchman.conf`; it belongs on the developer/build machine.
- If Watchman still reports a poison state after limits are fixed, run `watchman watch-del-all` and `watchman shutdown-server` again, then restart the build.
- If Metro only says Watchman is not running and does not mention inotify limits, confirm the repo has a `.git` directory or add an empty `.watchmanconfig` at the project root.
