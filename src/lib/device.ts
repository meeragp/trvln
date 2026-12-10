// The invitee's identity on a feedback link: a random token made by this
// browser and sent to trip-link as x-device-token. Kept in a first-party
// cookie and mirrored in localStorage so either surviving is enough.
//
// Why not an httpOnly cookie set by the server: the functions run on
// *.supabase.co, a different site from the app, and Safari drops third-party
// cookies. The server only ever stores a hash of this token.

const COOKIE = "trvln_device";
const STORAGE_KEY = "trvln:device";
const VALID = /^[0-9a-f]{32}$/;

const readCookie = (): string | null => {
  const match = document.cookie.split("; ").find(c => c.startsWith(`${COOKIE}=`));
  const value = match?.slice(COOKIE.length + 1) ?? null;
  return value && VALID.test(value) ? value : null;
};

const readStorage = (): string | null => {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value && VALID.test(value) ? value : null;
  } catch {
    return null;
  }
};

const persist = (token: string) => {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${COOKIE}=${token}; Max-Age=${60 * 60 * 24 * 400}; Path=/; SameSite=Lax${secure}`;
  try { localStorage.setItem(STORAGE_KEY, token); } catch { /* private mode: the cookie still holds it */ }
};

export function getDeviceToken(): string {
  const existing = readCookie() ?? readStorage();
  if (existing) {
    persist(existing); // refresh the cookie's lifetime, and heal whichever copy was missing
    return existing;
  }
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
  persist(token);
  return token;
}
