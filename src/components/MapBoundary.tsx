import { Component, type ReactNode } from "react";

// The day map is its own file, fetched when a day is first opened. A tab left
// open across a deploy asks for a file that is no longer there, and without a
// boundary that failure would unmount the whole page. Here it costs the map
// alone; reloading picks up the current version.
export class MapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Day map failed:", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="status" className="flex flex-wrap items-center gap-x-3 rounded-2xl border border-border/60 bg-muted/20 px-4 py-2 text-sm text-muted-foreground">
        <span>The map couldn't load.</span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="inline-flex min-h-11 items-center font-medium text-primary underline underline-offset-4 hover:text-foreground"
        >
          Reload the page
        </button>
      </div>
    );
  }
}
