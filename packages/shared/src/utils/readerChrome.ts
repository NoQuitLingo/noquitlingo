/** Scroll-direction hysteresis. Viewport changes caused by folding chrome are
 * geometry changes, not a reverse gesture. No scroll-frame React state lives here. */
export class ReaderChromeTracker {
  hidden = false;
  private offset: number | null = null;
  private viewport: number | undefined;
  private travel = 0;
  private direction = 0;

  show() {
    this.hidden = false;
    this.travel = 0;
    this.direction = 0;
  }

  scrollBy(delta: number) {
    if (!Number.isFinite(delta) || delta === 0) return;
    const direction = Math.sign(delta);
    if (direction !== this.direction) this.travel = 0;
    this.direction = direction;
    this.travel += Math.abs(delta);
    if (direction > 0 && this.travel >= 24) this.hidden = true;
    if (direction < 0 && this.travel >= 12) this.hidden = false;
  }

  scrollTo(offset: number, viewport?: number, userDriven = true) {
    if (!Number.isFinite(offset)) return;
    const next = Math.max(0, offset);
    const previous = this.offset;
    const resized = viewport !== undefined && this.viewport !== viewport;
    this.offset = next;
    this.viewport = viewport;
    if (!userDriven || previous === null || resized) {
      this.travel = 0;
      this.direction = 0;
      return;
    }
    if (next <= 4) this.show();
    else this.scrollBy(next - previous);
  }
}
