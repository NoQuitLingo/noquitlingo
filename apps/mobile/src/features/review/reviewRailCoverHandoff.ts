import type { LayoutChangeEvent } from "react-native";

type Header = {
  sourceId: string;
  uri: string | undefined;
  /** Only preview headers belong to a native letter pane. */
  initial?: string;
  top: number;
  paint: "pending" | "displayed" | "unavailable";
};

/** Tracks paint receipts, not images or leases. The two real image owners
 * still independently obey access changes, decode errors and eviction. */
export class ReviewRailCoverHandoff {
  private previews = new Set<Header>();
  private list = new Map<string, Header>();
  private notify?: () => void;

  subscribe(notify: () => void) {
    this.notify = notify;
    return () => {
      this.notify = undefined;
    };
  }

  canReveal(initial: string, height: number) {
    for (const preview of this.previews) {
      if (
        preview.initial !== initial ||
        preview.top >= height ||
        preview.paint !== "displayed"
      )
        continue;
      const live = this.list.get(preview.sourceId);
      // A changed/withdrawn cover must not be hidden by the old artwork.
      if (!live || (live.uri === preview.uri && live.paint === "pending"))
        return false;
    }
    return true;
  }

  header(sourceId: string, uri: string | undefined, initial?: string) {
    const header: Header = { sourceId, uri, initial, top: 0, paint: "pending" };
    let mounted = false;
    const changed = () => {
      if (mounted) this.notify?.();
    };
    const paint = (next: Header["paint"]) => {
      if (header.paint === next) return;
      header.paint = next;
      changed();
    };
    return {
      mount: () => {
        mounted = true;
        if (initial) this.previews.add(header);
        else this.list.set(sourceId, header);
        changed();
        return () => {
          mounted = false;
          if (initial) this.previews.delete(header);
          else if (this.list.get(sourceId) === header)
            this.list.delete(sourceId);
          this.notify?.();
        };
      },
      onLayout: initial
        ? ({ nativeEvent: { layout } }: LayoutChangeEvent) => {
            if (header.top === layout.y) return;
            header.top = layout.y;
            changed();
          }
        : undefined,
      onDisplayReset: () => paint("pending"),
      onDisplay: () => paint("displayed"),
      onUnavailable: () => paint("unavailable"),
    };
  }
}
