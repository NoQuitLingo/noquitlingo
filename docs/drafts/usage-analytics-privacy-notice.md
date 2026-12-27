# Usage analytics consent — compact draft

This replaces the long-page and custom-card previews with an operating-system
native confirmation dialog. The iOS implementation is wired into the existing
consent queue. This remains an unpublished disclosure draft, not a published
privacy policy, and does not enable usage analytics.

## Always visible

**Help improve NoQuitLingo**

Would you like to share usage analytics? This helps us understand which features
people use and improve the app.

We won't send your reading content, audio, or AI conversations.

**See data** — opens a native details sheet with an expandable data example

You can turn this off anytime in Settings.

**Not now** · **Allow**

## Expandable details

Show one pure, static JSON example from
`packages/shared/src/telemetry/dataExample.ts`, with clearly labelled dummy values.
The real-adapter test checks its fields and fixed flags against the current
sender (`posthogAdapter.ts`). Do not run the sender to render this disclosure,
and do not show a real user's identifiers, content or secrets. Opening the details
must never initialize the analytics SDK or collect an event before consent.

Show one usage event, not the full request envelope. `api_key`, `batch`, and
`sent_at` are delivery metadata and do not appear in the displayed example.
The event contains:

- `distinct_id`: an analytics-only pseudonymous identifier;
- `event`: an allowed event, such as `reading_opened`;
- `timestamp` and `uuid`;
- `properties`: feature, random visit/attempt IDs, platform, environment,
  release, definition version, and fixed SDK/privacy flags.

The example must include the actual fixed flags: `$geoip_disable: true`,
`$process_person_profile: false`, `$lib`, and `$lib_version`.

Keep the configured recipient, capture origin and privacy-notice URL in the
optional details, not in the short prompt. Explain briefly that visit/attempt
IDs are not book IDs. The actual sender still
uses its public project key to route requests; this is not a user password or
collected personal data. An example of one event is not a recording of every tap
or a complete list of all event types.

## iOS behavior

- The prompt uses a native system alert, not a custom React Native card.
- System alerts cannot contain an inline expander. “See data” opens a native
  sheet with a native disclosure group; “Done” returns to the confirmation.
- Both decisions are readily accessible. Viewing data is not consent.
- The existing queue retains the offer while details are shown. Backgrounding,
  account changes and renewed learning/playback retire both surfaces; stale
  native actions must not save a decision.
- Only an explicit, still-current “Allow” or “Not now” choice reaches the existing
  consent persistence path. The optional SDK still loads only after durable consent.
- The separate local UI-verification harness displays choices without saving
  consent or starting analytics. Its reset button is not part of the shipped UI.

Actual collection still requires approved disclosure, valid public capture
configuration, and explicit consent. Essential service health and backend error
reporting remain separate from this optional choice.
