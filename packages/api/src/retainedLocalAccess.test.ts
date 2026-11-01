import { describe, expect, it } from "vitest";
import { restoreRetainedLocalAccess } from "./retainedLocalAccess";

const scope = JSON.stringify(["https://example.test", "saved-profile-id"]);
const binding = {
  schema: 1,
  scope,
  subject: "42",
  verifiedAt: 1,
  user: {
    id: "42",
    email: "local@example.test",
    username: "Reader",
    avatar_url: null,
    role: "admin",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
  },
};
describe("retained local admission", () => {
  it("does not restore a verification-only account as retained learning access", () => {
    expect(
      restoreRetainedLocalAccess(
        JSON.stringify({
          ...binding,
          user: {
            ...binding.user,
            email_verification_required: true,
            is_verified: false,
          },
        }),
        scope,
      ),
    ).toBeNull();
    const verified = restoreRetainedLocalAccess(
      JSON.stringify({
        ...binding,
        user: {
          ...binding.user,
          email_verification_required: true,
          is_verified: true,
        },
      }),
      scope,
    );
    expect(verified?.user.is_verified).toBe(true);
    expect(verified?.user.email_verification_required).toBe(true);
  });
  it("restores an aged binding without granting a saved admin role", () => {
    const restored = restoreRetainedLocalAccess(JSON.stringify(binding), scope);
    expect(restored?.verifiedAt).toBe(1);
    expect(restored?.user.role).toBe("user");
    expect(restored?.user.id).toBe("42");
  });
  it("keeps deployment/profile identity separate from the server subject", () => {
    expect(
      restoreRetainedLocalAccess(JSON.stringify(binding), scope),
    ).not.toBeNull();
    expect(
      restoreRetainedLocalAccess(
        JSON.stringify(binding),
        JSON.stringify(["https://other.test", "saved-profile-id"]),
      ),
    ).toBeNull();
  });
  it("rejects an unverified profile and a changed subject", () => {
    expect(
      restoreRetainedLocalAccess(JSON.stringify(binding.user), scope),
    ).toBeNull();
    expect(
      restoreRetainedLocalAccess(
        JSON.stringify({ ...binding, subject: "43" }),
        scope,
      ),
    ).toBeNull();
    expect(restoreRetainedLocalAccess(null, scope)).toBeNull();
  });
});
