export function evaluateDesktopDevPreflight(report) {
  if (report.platform !== "linux") {
    return {
      allowLaunch: true,
      level: "ready",
      messages: [],
    };
  }

  if (report.readiness.state === "apparmor-profile-unverified") {
    const profile = report.appArmor.matchingProfiles.find(
      (candidate) => candidate.loaded == null,
    );
    return {
      allowLaunch: true,
      level: "warning",
      messages: [
        "A matching AppArmor userns profile is installed, but this user cannot inspect the kernel's loaded profile set.",
        "Continuing with the normal sandboxed launch; Electron itself will provide the runtime proof.",
        profile
          ? `If launch fails, verify it with: sudo apparmor_status | grep -F '${profile.profileName}'`
          : "If launch fails, verify the profile with privileged apparmor_status.",
      ],
    };
  }

  if (report.readiness.launchAllowed) {
    return {
      allowLaunch: true,
      level: "ready",
      messages: [],
    };
  }

  const messages = [
    "LumoraLingo desktop cannot start with a verified Chromium sandbox on this host.",
    `Reason: ${report.readiness.reason}`,
  ];
  if (
    report.appArmor.enabled &&
    report.kernel.appArmorRestrictUnprivilegedUserns === "1"
  ) {
    messages.push(
      "Ubuntu AppArmor restricts unprivileged user namespaces.",
      "Run this one-time secure setup:",
      "  pnpm --filter @lumoralingo/desktop sandbox:setup:apparmor",
      "Then rerun the normal desktop command.",
    );
  } else {
    messages.push(
      "Inspect the host with:",
      "  pnpm --filter @lumoralingo/desktop sandbox:doctor",
    );
  }
  messages.push(
    "The preflight will not invoke sudo or disable Chromium's sandbox automatically.",
  );

  return {
    allowLaunch: false,
    level: "blocked",
    messages,
  };
}
