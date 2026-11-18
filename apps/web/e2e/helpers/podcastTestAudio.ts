import type { Page } from "@playwright/test";

export async function installPodcastTestAudio(page: Page) {
  await page.addInitScript(() => {
    class FakeAudio extends EventTarget {
      preload = "";
      duration = 180;
      playbackRate = 1;
      paused = true;
      ended = false;
      privateSrc = "";
      privateCurrentTime = 0;

      constructor(src?: string) {
        super();
        const testWindow = window as Window & {
          __podcastTestAudios?: FakeAudio[];
        };
        testWindow.__podcastTestAudios ??= [];
        testWindow.__podcastTestAudios.push(this);
        if (src) this.src = src;
      }

      get src() {
        return this.privateSrc;
      }

      set src(value: string) {
        this.privateSrc = value;
        this.paused = true;
        this.ended = false;
        window.setTimeout(() => {
          this.dispatchEvent(new Event("loadedmetadata"));
          this.dispatchEvent(new Event("canplay"));
        }, 0);
      }

      get currentTime() {
        return this.privateCurrentTime;
      }

      set currentTime(value: number) {
        this.privateCurrentTime = Math.max(0, Number(value) || 0);
        this.dispatchEvent(new Event("timeupdate"));
      }

      async play() {
        this.paused = false;
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
      }

      pause() {
        if (this.paused) return;
        this.paused = true;
        this.dispatchEvent(new Event("pause"));
      }

      load() {
        this.dispatchEvent(new Event("loadedmetadata"));
        this.dispatchEvent(new Event("canplay"));
      }
    }

    Object.defineProperty(window, "Audio", {
      configurable: true,
      writable: true,
      value: FakeAudio,
    });
  });
}
