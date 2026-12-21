/** Per-call playback snapshot shared by the audio port and the call light. */
export class AssistantPlaybackState {
  private playing = false;
  private readonly listeners = new Set<() => void>();

  get = () => this.playing;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  set(playing: boolean) {
    if (this.playing === playing) return;
    this.playing = playing;
    for (const listener of this.listeners) listener();
  }
}
