import {
  GOOGLE_ACCESS_TOKEN_EXPIRES_KEY,
  GOOGLE_ACCESS_TOKEN_KEY,
  GOOGLE_EMAIL_KEY,
  LAST_SUCCESS_AT_KEY,
  LAST_SUCCESS_SUMMARY_KEY,
  POSITION_KEY,
  SHIFT_CALENDAR_ID_KEY,
  createTokenStore,
  parseLastSuccess,
  type KeyValueStorage,
} from './storage.ts';

export const TIME_ZONE_KEY = 'timeZone';
export const INSTALL_PAGE_OPENED_KEY = 'installPageOpened';
export const GOOGLE_SIGNED_OUT_KEY = 'googleSignedOut';

export interface OnboardingProgress {
  positionCaptured: boolean;
  googleConnected: boolean;
  googleEmail: string;
  firstSyncDone: boolean;
  syncTimeZone: string;
}

export const ONBOARDING_STORAGE_KEYS = [
  POSITION_KEY,
  TIME_ZONE_KEY,
  LAST_SUCCESS_AT_KEY,
  LAST_SUCCESS_SUMMARY_KEY,
  GOOGLE_ACCESS_TOKEN_KEY,
  GOOGLE_ACCESS_TOKEN_EXPIRES_KEY,
  GOOGLE_EMAIL_KEY,
] as const;

const ianaTimeZoneCache = new Map<string, boolean>();

export function isIanaTimeZone(value: string): boolean {
  const cached = ianaTimeZoneCache.get(value);
  if (cached !== undefined) {
    return cached;
  }
  let valid: boolean;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    valid = true;
  } catch {
    valid = false;
  }
  if (ianaTimeZoneCache.size >= 128) {
    const oldest = ianaTimeZoneCache.keys().next().value;
    if (oldest !== undefined) {
      ianaTimeZoneCache.delete(oldest);
    }
  }
  ianaTimeZoneCache.set(value, valid);
  return valid;
}

export function effectiveTimeZone(stored: unknown, browserZone: string): string {
  if (typeof stored !== 'string') {
    return browserZone;
  }
  const trimmed = stored.trim();
  if (!isIanaTimeZone(trimmed)) {
    return browserZone;
  }
  return trimmed;
}

export async function timeZoneForSync(storage: KeyValueStorage, browserZone: string): Promise<string> {
  const items = await storage.get([TIME_ZONE_KEY]);
  return effectiveTimeZone(items[TIME_ZONE_KEY], browserZone);
}

export async function saveTimeZone(storage: KeyValueStorage, value: string): Promise<'saved' | 'invalid'> {
  const trimmed = value.trim();
  if (trimmed !== '' && !isIanaTimeZone(trimmed)) {
    return 'invalid';
  }
  await storage.set({ [TIME_ZONE_KEY]: trimmed });
  return 'saved';
}

export async function readOnboardingProgress(storage: KeyValueStorage, browserZone: string): Promise<OnboardingProgress> {
  const items = await storage.get(ONBOARDING_STORAGE_KEYS);
  const positionId = items[POSITION_KEY];
  const override = items[TIME_ZONE_KEY];
  const accessToken = items[GOOGLE_ACCESS_TOKEN_KEY];
  const expiresAt = items[GOOGLE_ACCESS_TOKEN_EXPIRES_KEY];
  const email = items[GOOGLE_EMAIL_KEY];
  const connected = typeof accessToken === 'string' && accessToken.length > 0 && typeof expiresAt === 'number';
  return {
    positionCaptured: typeof positionId === 'string' && positionId.length > 0,
    googleConnected: connected,
    googleEmail: connected && typeof email === 'string' ? email : '',
    firstSyncDone: parseLastSuccess(items[LAST_SUCCESS_AT_KEY], items[LAST_SUCCESS_SUMMARY_KEY]) !== null,
    syncTimeZone: effectiveTimeZone(override, browserZone),
  };
}

export async function maybeOpenInstallPage(
  reason: string,
  deps: {
    storage: KeyValueStorage;
    pageUrl: string;
    open(url: string): Promise<unknown>;
  },
): Promise<boolean> {
  const items = await deps.storage.get([INSTALL_PAGE_OPENED_KEY]);
  if (reason !== 'install' || items[INSTALL_PAGE_OPENED_KEY] === true) {
    return false;
  }
  await deps.storage.set({ [INSTALL_PAGE_OPENED_KEY]: true });
  await deps.open(deps.pageUrl);
  return true;
}

async function revokeToken(
  token: string | null,
  revoke: (accessToken: string) => Promise<void>,
): Promise<'revoked' | 'cleared' | 'forgotten'> {
  if (!token) {
    return 'cleared';
  }
  try {
    await revoke(token);
    return 'revoked';
  } catch {
    return 'forgotten';
  }
}

export async function disconnectExtension(deps: {
  loadToken(): Promise<string | null>;
  revoke(accessToken: string): Promise<void>;
  clearAll(): Promise<void>;
}): Promise<'revoked' | 'cleared' | 'forgotten'> {
  const outcome = await revokeToken(await deps.loadToken(), deps.revoke);
  await deps.clearAll();
  return outcome;
}

export async function revokeGoogleAccessToken(
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  accessToken: string,
): Promise<void> {
  const response = await fetchImpl('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: accessToken }),
  });
  if (!response.ok) {
    throw new Error(`Google revoke failed: ${response.status}`);
  }
}

/** Signing out keeps ADP and time-zone settings, but never reuses another account's calendar. */
export async function signOutGoogle(storage: KeyValueStorage, revoke: (token: string) => Promise<void>): Promise<boolean> {
  const token = await createTokenStore(storage).load();
  const outcome = await revokeToken(token?.accessToken ?? null, revoke);
  await storage.set({
    [GOOGLE_ACCESS_TOKEN_KEY]: null,
    [GOOGLE_ACCESS_TOKEN_EXPIRES_KEY]: null,
    [GOOGLE_EMAIL_KEY]: null,
    [GOOGLE_SIGNED_OUT_KEY]: true,
    [SHIFT_CALENDAR_ID_KEY]: null,
    [LAST_SUCCESS_AT_KEY]: null,
    [LAST_SUCCESS_SUMMARY_KEY]: null,
  });
  return outcome !== 'forgotten';
}
