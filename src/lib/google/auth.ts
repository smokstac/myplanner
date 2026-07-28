/**
 * Browser-side Google OAuth via Google Identity Services (GIS).
 *
 * This uses the implicit token flow, which is the only flow a static browser app
 * can complete without a server holding a client secret. Consequences worth
 * knowing:
 *
 *   - Access tokens live ~1 hour and there is no refresh token. We re-request
 *     silently (`prompt: ''`) when one expires; Google grants it without UI as
 *     long as the user's consent is still on file.
 *   - The token is held in memory only. A page reload drops it and triggers a
 *     silent re-request, so nothing long-lived sits in web storage.
 */

const SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
].join(' ');

const GIS_SRC = 'https://accounts.google.com/gsi/client';

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string }): void;
}

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient(config: {
            client_id: string;
            scope: string;
            callback: (resp: TokenResponse) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }): TokenClient;
          revoke(token: string, done: () => void): void;
        };
      };
    };
  }
}

let scriptPromise: Promise<void> | null = null;
let tokenClient: TokenClient | null = null;
let tokenClientId = '';
let accessToken: string | null = null;
let expiresAtMs = 0;

/** Pending request, so concurrent callers share one consent round-trip. */
let inFlight: {
  resolve: (token: string) => void;
  reject: (err: Error) => void;
} | null = null;

export class GoogleAuthError extends Error {
  constructor(
    message: string,
    /** True when the failure is fixable only by a user gesture + consent UI. */
    readonly needsConsent = false,
  ) {
    super(message);
    this.name = 'GoogleAuthError';
  }
}

function loadGisScript(): Promise<void> {
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<void>((resolve, reject) => {
    if (window.google?.accounts?.oauth2) return resolve();

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${GIS_SRC}"]`);
    const script = existing ?? document.createElement('script');
    script.src = GIS_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener('load', () => resolve());
    script.addEventListener('error', () => {
      scriptPromise = null; // allow a retry after a transient network failure
      reject(new GoogleAuthError('Could not load Google Identity Services. Check your network.'));
    });
    if (!existing) document.head.appendChild(script);
  });

  return scriptPromise;
}

function ensureTokenClient(clientId: string): TokenClient {
  if (tokenClient && tokenClientId === clientId) return tokenClient;

  if (!window.google?.accounts?.oauth2) {
    throw new GoogleAuthError('Google Identity Services is not loaded yet.');
  }

  tokenClientId = clientId;
  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: SCOPES,
    callback: (resp) => {
      const pending = inFlight;
      inFlight = null;
      if (!pending) return;

      if (resp.error || !resp.access_token) {
        pending.reject(
          new GoogleAuthError(
            resp.error_description || resp.error || 'Google denied the token request.',
            true,
          ),
        );
        return;
      }

      accessToken = resp.access_token;
      // Retire the token a minute early so a request never starts on a token
      // that expires mid-flight.
      expiresAtMs = Date.now() + (resp.expires_in ?? 3600) * 1000 - 60_000;
      pending.resolve(accessToken);
    },
    error_callback: (err) => {
      const pending = inFlight;
      inFlight = null;
      pending?.reject(
        new GoogleAuthError(err.message || 'Google sign-in was dismissed or blocked.', true),
      );
    },
  });

  return tokenClient;
}

export function hasValidToken(): boolean {
  return accessToken !== null && Date.now() < expiresAtMs;
}

/**
 * Get a usable access token.
 *
 * `interactive: false` attempts a silent grant and fails fast if consent UI
 * would be required — use it on app start. `interactive: true` may open the
 * Google popup and must therefore be called from a user gesture.
 */
export function getAccessToken(
  clientId: string,
  { interactive = false }: { interactive?: boolean } = {},
): Promise<string> {
  if (!clientId) {
    return Promise.reject(
      new GoogleAuthError('No Google client ID configured. Add one in Settings.'),
    );
  }
  if (hasValidToken()) return Promise.resolve(accessToken!);

  return loadGisScript().then(
    () =>
      new Promise<string>((resolve, reject) => {
        if (inFlight) {
          return reject(new GoogleAuthError('A Google sign-in is already in progress.'));
        }
        const client = ensureTokenClient(clientId);
        inFlight = { resolve, reject };

        // '' asks Google to skip the consent screen when it already has a
        // grant on file; 'consent' forces the picker for the initial connect.
        client.requestAccessToken({ prompt: interactive ? 'consent' : '' });
      }),
  );
}

/** Drop the in-memory token and revoke the grant with Google. */
export async function revoke(): Promise<void> {
  const token = accessToken;
  accessToken = null;
  expiresAtMs = 0;
  if (!token || !window.google?.accounts?.oauth2) return;
  await new Promise<void>((resolve) => window.google!.accounts.oauth2.revoke(token, resolve));
}

/** Forget the token without revoking, e.g. on a 401. */
export function clearToken(): void {
  accessToken = null;
  expiresAtMs = 0;
}
