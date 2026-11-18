type ShortAudioOwner = { stop: () => void | Promise<void> };
let active: ShortAudioOwner | null = null;

/** Retire speech/previews before microphone capture or another non-audio action. */
export async function stopShortAudio(): Promise<void> {
  const previous = active;
  active = null;
  try {
    await previous?.stop();
  } catch {
    /* Cleanup failure must not block microphone capture. */
  }
}

/** Short previews and dictionary speech share a slot, independent of long-form playback. */
export function claimShortAudio(stop: ShortAudioOwner["stop"]) {
  const previous = active;
  const owner = { stop };
  active = owner;
  let stopped: void | Promise<void>;
  try {
    // Retire the previous owner synchronously before admitting the next preview.
    stopped = previous?.stop();
  } catch {
    stopped = undefined;
  }
  return {
    ready: Promise.resolve(stopped).catch(() => undefined),
    isCurrent: () => active === owner,
    release: () => {
      if (active === owner) active = null;
    },
  };
}
