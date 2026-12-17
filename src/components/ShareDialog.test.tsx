import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ShareDialog } from "./ShareDialog";

const base = {
  open: true,
  onOpenChange: () => {},
  url: null,
  themeLabel: "🌿 Slow Lisbon",
  themeReady: true,
  themeCount: 3,
  readyCount: 3,
  organizerName: "Maya",
  onOrganizerNameChange: async () => {},
  hasLockedContent: false,
  onStopSharing: async () => {},
};

describe("ShareDialog", () => {
  it("from one open theme, asks whether to share every option or just this one", () => {
    const onChoose = vi.fn();
    render(<ShareDialog {...base} step="choose" scope="theme" onChoose={onChoose} />);
    fireEvent.click(screen.getByRole("button", { name: /All 3 options/ }));
    fireEvent.click(screen.getByRole("button", { name: /Just 🌿 Slow Lisbon/ }));
    expect(onChoose.mock.calls).toEqual([["trip"], ["theme"]]);
  });

  it("can't share a theme on its own while it's being written, and says what a whole-trip link leaves out", () => {
    render(<ShareDialog {...base} step="choose" scope="theme" onChoose={() => {}} themeReady={false} readyCount={2} />);
    expect(screen.getByRole("button", { name: /Just 🌿 Slow Lisbon/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /All 3 options/ })).toBeEnabled();
    expect(screen.getByText(/1 still being written/)).toBeInTheDocument();
  });

  it("a whole-trip link says friends compare and pick, and stops as one", () => {
    render(<ShareDialog {...base} step="link" scope="trip" onChoose={() => {}} url="https://app.test/t/abc" />);
    expect(screen.getByText(/Send all 3 options to your group/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop sharing all options" })).toBeInTheDocument();
  });

  it("a one-theme link offers the whole trip instead", () => {
    const onChoose = vi.fn();
    render(<ShareDialog {...base} step="link" scope="theme" onChoose={onChoose} url="https://app.test/t/abc" />);
    fireEvent.click(screen.getByRole("button", { name: "Share all 3 options in one link instead" }));
    expect(onChoose).toHaveBeenCalledWith("trip");
    expect(screen.getByRole("button", { name: "Stop sharing this theme" })).toBeInTheDocument();
  });
});
