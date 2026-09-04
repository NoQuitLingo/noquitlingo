export interface CaptionPartialSnapshot {
  segmentId: number;
  revision: number;
  text: string;
}

export interface CaptionFinalSegment {
  segmentId: number;
  text: string;
}

interface PartialSegmentState {
  revision: number;
  text: string;
}

export class RealtimeCaptionTranscriptAccumulator {
  private readonly finalSegments = new Map<number, string>();
  private readonly partialSegments = new Map<number, PartialSegmentState>();

  applyPartial(snapshot: CaptionPartialSnapshot): boolean {
    if (this.finalSegments.has(snapshot.segmentId)) return false;
    const current = this.partialSegments.get(snapshot.segmentId);
    if (current && snapshot.revision <= current.revision) return false;
    this.partialSegments.set(snapshot.segmentId, {
      revision: snapshot.revision,
      text: snapshot.text,
    });
    return true;
  }

  applyFinal(segment: CaptionFinalSegment): boolean {
    const previous = this.finalSegments.get(segment.segmentId);
    if (previous !== undefined) return false;
    this.partialSegments.delete(segment.segmentId);
    this.finalSegments.set(segment.segmentId, segment.text);
    return true;
  }

  get text(): string {
    const segmentIds = new Set([
      ...this.finalSegments.keys(),
      ...this.partialSegments.keys(),
    ]);
    return joinCaptionSegments(
      [...segmentIds]
        .sort((left, right) => left - right)
        .map(
          (segmentId) =>
            this.finalSegments.get(segmentId) ??
            this.partialSegments.get(segmentId)?.text ??
            "",
        ),
    );
  }

  reset(): void {
    this.finalSegments.clear();
    this.partialSegments.clear();
  }
}

export function joinCaptionSegments(segments: string[]): string {
  let result = "";
  for (const rawSegment of segments) {
    const segment = rawSegment.trim();
    if (!segment) continue;
    if (!result) {
      result = segment;
      continue;
    }
    const previous = result.at(-1) ?? "";
    const first = segment[0] ?? "";
    const needsSpace =
      /[A-Za-z0-9.!?,:;]/.test(previous) && /[A-Za-z0-9]/.test(first);
    result += `${needsSpace ? " " : ""}${segment}`;
  }
  return result;
}
