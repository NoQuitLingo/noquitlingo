export const workspaceInset = 12;
export const readerWaveGap = 12;
export const waveformLead = 9;
export const clipClockMinHeight = 32;
export const clipPlaySize = (height: number) => (height < 360 ? 56 : 68);

export function clipLineScrollOffset(
  y: number,
  height: number,
  offset: number,
  viewport: number,
) {
  if (y < offset || height > viewport) return Math.max(0, y);
  if (y + height > offset + viewport) return y + height - viewport;
  return offset;
}

// Height is the workspace itself: header, transport, tools and footer are
// siblings, so neither the transcript nor Fine seek can displace them.
export function fitClipWorkspace(
  height: number,
  clockHeight: number,
  transcriptHeight: number | null,
  fontScale: number,
) {
  const available = Math.floor(height - 2 * workspaceInset - clockHeight);
  if (transcriptHeight === null) {
    return { waveHeight: Math.max(96, Math.min(112, available)) };
  }
  const shared = available - readerWaveGap;
  const minReader = Math.min(transcriptHeight, 72 * fontScale);
  const waveHeight = Math.max(56, Math.min(64, shared - minReader));
  // If even two lines won't fit, scroll text and waveform together. Transport
  // and grading stay outside this scroller, including in landscape.
  return {
    waveHeight,
    readerMaxHeight:
      shared - waveHeight >= minReader ? shared - waveHeight : undefined,
  };
}
