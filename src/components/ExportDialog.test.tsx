import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { portugalPreferences, portugalTrip } from "@/test/fixtures/portugalTrip";
import { ExportDialog } from "./ExportDialog";

const show = (props = {}) => render(
  <ExportDialog open onOpenChange={() => {}} data={portugalTrip} preferences={portugalPreferences}
    themeName="Slow Portugal" hasLockedContent={false} {...props} />,
);
const scope = "https://www.googleapis.com/auth/drive.file";

/** Google's sign-in, answering the way the traveler did. */
function signIn(answer: { access_token?: string; error?: string; scope?: string }) {
  vi.stubGlobal("google", { accounts: { oauth2: {
    initTokenClient: ({ callback }: { callback: (r: typeof answer) => void }) => ({ requestAccessToken: () => callback(answer) }),
  } } });
}
const googleButton = async () => {
  const button = await screen.findByRole("button", { name: "Make a Google Sheet" });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
};

describe("ExportDialog", () => {
  beforeEach(() => vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "client"));
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it("offers only the file when Google isn't set up", () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
    show();
    expect(screen.getByRole("button", { name: "Download spreadsheet" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Google Sheet/ })).toBeNull();
  });

  it("uploads the trip as a Google Sheet and links to it", async () => {
    signIn({ access_token: "token", scope });
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ id: "1", webViewLink: "https://docs.google.com/spreadsheets/d/1/edit" })));
    vi.stubGlobal("fetch", fetchMock);
    show();
    fireEvent.click(await googleButton());
    expect(await screen.findByRole("link", { name: "Open your sheet" })).toHaveAttribute("href", "https://docs.google.com/spreadsheets/d/1/edit");
    expect(fetchMock.mock.calls[0][1].headers).toMatchObject({ Authorization: "Bearer token" });
  });

  it("goes back to the choice when the traveler says no, without uploading", async () => {
    signIn({ error: "access_denied" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    show();
    fireEvent.click(await googleButton());
    await googleButton();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats an unticked Drive permission as a no", async () => {
    signIn({ access_token: "token", scope: "openid" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    show();
    fireEvent.click(await googleButton());
    await googleButton();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says when locked days will be blank", () => {
    show({ hasLockedContent: true });
    expect(screen.getByText(/Locked days stay blank/)).toBeInTheDocument();
  });
});
