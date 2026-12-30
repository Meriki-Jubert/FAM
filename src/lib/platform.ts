import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';

const PREF_SERVER_URL = 'fams.server_url';
const PREF_MOBILE_TOKEN = 'fams.mobile_token';

let cachedServerUrl: string | null = null;
let cachedMobileToken: string | null = null;
let hydrated = false;

export type ServerUrlValidation =
  | { ok: true; url: string }
  | { ok: false; error: string };

export function normalizeAndValidateServerUrl(raw: string): ServerUrlValidation {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter your FAMS HTTPS server address (for example, https://192.168.1.60:8443).' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Enter a valid HTTPS URL starting with https://.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only HTTPS server addresses are allowed (starting with https://).' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Do not include a username or password in the server address.' };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'Server address must include a hostname or IP address.' };
  }

  const normalized = `${parsed.protocol}//${parsed.host}`;
  return { ok: true, url: normalized };
}

export function isNativePlatform(): boolean {
  try {
    return typeof Capacitor !== 'undefined' && Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isNativeAndroid(): boolean {
  try {
    return isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export async function hydratePlatformConfig(): Promise<{
  isNative: boolean;
  serverUrl: string | null;
  hasMobileToken: boolean;
}> {
  if (!isNativePlatform()) {
    hydrated = true;
    return { isNative: false, serverUrl: null, hasMobileToken: false };
  }

  try {
    const [urlRes, tokenRes] = await Promise.all([
      Preferences.get({ key: PREF_SERVER_URL }),
      Preferences.get({ key: PREF_MOBILE_TOKEN }),
    ]);

    if (urlRes.value) {
      const check = normalizeAndValidateServerUrl(urlRes.value);
      cachedServerUrl = check.ok ? check.url : null;
    } else {
      cachedServerUrl = null;
    }
    cachedMobileToken = tokenRes.value?.trim() || null;
  } catch {
    cachedServerUrl = null;
    cachedMobileToken = null;
  } finally {
    hydrated = true;
  }

  return {
    isNative: true,
    serverUrl: cachedServerUrl,
    hasMobileToken: Boolean(cachedMobileToken),
  };
}

export function isPlatformHydrated(): boolean {
  return hydrated;
}

export function getServerUrl(): string | null {
  return cachedServerUrl;
}

export async function setServerUrl(rawUrl: string): Promise<string> {
  const check = normalizeAndValidateServerUrl(rawUrl);
  if (!check.ok) {
    throw new Error(check.error);
  }
  cachedServerUrl = check.url;
  if (isNativePlatform()) {
    await Preferences.set({ key: PREF_SERVER_URL, value: check.url });
  }
  return check.url;
}

export async function clearServerUrl(): Promise<void> {
  cachedServerUrl = null;
  if (isNativePlatform()) {
    await Preferences.remove({ key: PREF_SERVER_URL });
  }
}

export function getMobileToken(): string | null {
  return cachedMobileToken;
}

export async function setMobileToken(token: string | null): Promise<void> {
  const clean = token?.trim() || null;
  cachedMobileToken = clean;
  if (isNativePlatform()) {
    if (clean) {
      await Preferences.set({ key: PREF_MOBILE_TOKEN, value: clean });
    } else {
      await Preferences.remove({ key: PREF_MOBILE_TOKEN });
    }
  }
}

export function resolveApiUrl(path: string): string {
  if (/^https:\/\//i.test(path)) return path;
  if (!isNativePlatform() || !cachedServerUrl) {
    return path;
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${cachedServerUrl}${normalizedPath}`;
}

export interface ServerConnectionTestResult {
  ok: boolean;
  normalizedUrl?: string;
  database?: string;
  error?: string;
  likelyTlsIssue?: boolean;
}

export async function testServerConnection(rawUrl: string): Promise<ServerConnectionTestResult> {
  const check = normalizeAndValidateServerUrl(rawUrl);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetch(`${check.url}/health`, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'X-Fams-Client': 'capacitor',
      },
    });
    if (!response.ok) {
      return {
        ok: false,
        normalizedUrl: check.url,
        error: `Server responded with status ${response.status}. Confirm FAMS is running and healthy.`,
      };
    }
    const body = (await response.json().catch(() => null)) as {
      status?: string;
      service?: string;
      database?: string;
    } | null;
    if (!body || body.service !== 'fams' || body.status !== 'ok') {
      return {
        ok: false,
        normalizedUrl: check.url,
        error: 'The address responded, but it does not look like a healthy FAMS server.',
      };
    }
    return {
      ok: true,
      normalizedUrl: check.url,
      database: body.database ?? 'connected',
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    if (isAbort) {
      return {
        ok: false,
        normalizedUrl: check.url,
        error: 'Connection timed out. Confirm your phone is on the same Wi-Fi and the server port is reachable.',
      };
    }
    return {
      ok: false,
      normalizedUrl: check.url,
      likelyTlsIssue: true,
      error:
        'Could not verify a secure connection to this server. If your home server uses a self-signed certificate, install your FAMS root CA certificate on this phone first.',
    };
  } finally {
    clearTimeout(timeoutId);
  }
}
