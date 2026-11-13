type ShortAudioOwner = { stop: () => void | Promise<void> };
let active: ShortAudioOwner | null = null;

/** Short previews and dictionary speech share a slot, independent of long-form playback. */
export function claimShortAudio(stop: ShortAudioOwner["stop"]) {
  const previous = active;
  const owner = { stop };
  active = owner;
  let stopped: void | Promise<void>;
  try {
    // Invoke synchronously so browser speech keeps the click's user activation.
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
