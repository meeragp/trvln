// Makes a Google Sheet in the traveler's own Drive from an .xlsx file.
//
// Everything happens in the browser: Google's sign-in window hands back a
// short-lived token that is used once and never stored. The drive.file scope
// only reaches files this app creates, so it can't see the rest of a Drive.

const SCRIPT = "https://accounts.google.com/gsi/client";
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

interface TokenResponse { access_token?: string; error?: string; scope?: string }
interface TokenClient { requestAccessToken: () => void }
interface GoogleAccounts {
  accounts: { oauth2: { initTokenClient: (config: {
    client_id: string;
    scope: string;
    callback: (response: TokenResponse) => void;
    error_callback: (error: { type: string }) => void;
  }) => TokenClient } };
}

const google = () => (window as unknown as { google?: GoogleAccounts }).google;

/** The app's Google client id. Without one, only the Excel file is offered. */
export const googleClientId = (): string | undefined => import.meta.env.VITE_GOOGLE_CLIENT_ID || undefined;

/** The traveler closed Google's window or said no: not an error to report. */
export class SignInCancelled extends Error {}

let loading: Promise<void> | null = null;

/** Loads Google's sign-in. Call before the click that needs it: a browser only
 *  allows the window to open straight from a click. */
export function loadGoogleSignIn(): Promise<void> {
  if (google()?.accounts?.oauth2) return Promise.resolve();
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      loading = null; // the next try loads it again
      reject(new Error("Google sign-in didn't load"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** Opens Google's window. Runs synchronously up to there; see loadGoogleSignIn. */
export function requestDriveToken(clientId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const oauth = google()?.accounts?.oauth2;
    if (!oauth) { reject(new Error("Google sign-in isn't ready")); return; }
    oauth.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: ({ access_token, error, scope }) => {
        if (error === "access_denied") reject(new SignInCancelled());
        // Google lets people sign in but leave the permission unticked.
        else if (access_token && scope && !scope.split(" ").includes(SCOPE)) reject(new SignInCancelled());
        else if (access_token) resolve(access_token);
        else reject(new Error(error || "Google sign-in failed"));
      },
      error_callback: ({ type }) =>
        reject(type === "popup_closed" ? new SignInCancelled() : new Error(`Google sign-in failed: ${type}`)),
    }).requestAccessToken();
  });
}

/** Uploads the file as a Google Sheet and returns its link. */
export async function createGoogleSheet(token: string, title: string, file: Blob): Promise<string> {
  const boundary = `trip-${crypto.randomUUID()}`;
  const metadata = JSON.stringify({ name: title, mimeType: "application/vnd.google-apps.spreadsheet" });
  const response = await fetch(UPLOAD, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` },
    body: new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n`,
      `--${boundary}\r\nContent-Type: ${XLSX}\r\n\r\n`, file, `\r\n--${boundary}--`,
    ]),
  });
  if (!response.ok) throw new Error(`Google Drive answered ${response.status}`);
  const { id, webViewLink } = await response.json() as { id: string; webViewLink?: string };
  return webViewLink ?? `https://docs.google.com/spreadsheets/d/${id}/edit`;
}
