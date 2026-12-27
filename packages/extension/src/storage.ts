import type { LastSuccess, StateStore, SyncAttempt, SyncDiagnostics, SyncHistory, SyncSummary } from '@adp-calendar/core';
import type { StoredGoogleToken, TokenStore } from './google-auth.ts';
import type { CalendarIdStore } from './google-calendar.ts';

export const POSITION_KEY = 'positionId';
export const GOOGLE_EMAIL_KEY = 'googleAccountEmail';
export const GOOGLE_ACCESS_TOKEN_KEY = 'googleAccessToken';
export const GOOGLE_ACCESS_TOKEN_EXPIRES_KEY = 'googleAccessTokenExpiresAt';
export const LAST_SUCCESS_AT_KEY = 'lastSuccessAt';
export const LAST_SUCCESS_SUMMARY_KEY = 'lastSuccessSummary';
export const SIGN_IN_NOTIFIED_KEY = 'signInNotified';
export const SYNC_ATTEMPTS_KEY = 'syncAttempts';
export const REAUTH_TAB_ID_KEY = 'reauthTabId';
export const SHIFT_CALENDAR_ID_KEY = 'shiftCalendarId';

export interface KeyValueStorage {
  get(keys: readonly string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

const UNDEFINED_SNAPSHOT_VALUE = {};

export function createSnapshotStorage(storage: KeyValueStorage, initial: Record<string, unknown>): KeyValueStorage {
  const cache: Record<string, unknown> = Object.create(null);
  for (const [key, value] of Object.entries(initial)) {
    cache[key] = value === undefined ? UNDEFINED_SNAPSHOT_VALUE : value;
  }
  return {
    get(keys) {
      const result: Record<string, unknown> = {};
      let unseeded: string[] | null = null;
      for (const key of keys) {
        const cached = cache[key];
        if (cached !== undefined) {
          result[key] = cached === UNDEFINED_SNAPSHOT_VALUE ? undefined : cached;
        } else if (unseeded) {
          unseeded.push(key);
        } else {
          unseeded = [key];
        }
      }
      if (unseeded === null) {
        return Promise.resolve(result);
      }
      return storage.get(unseeded).then((items) => Object.assign(result, items));
    },
    async set(items) {
      await storage.set(items);
      for (const [key, value] of Object.entries(items)) {
        if (cache[key] !== undefined) {
          cache[key] = value === undefined ? UNDEFINED_SNAPSHOT_VALUE : value;
        }
      }
    },
  };
}

function createKeySlot<T>(storage: KeyValueStorage, key: string, parse: (value: unknown) => T | null) {
  return {
    async get() {
      const items = await storage.get([key]);
      return parse(items[key]);
    },
    async set(value: T) {
      await storage.set({ [key]: value });
    },
    async clear() {
      await storage.set({ [key]: null });
    },
  };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function createStoredState(storage: KeyValueStorage): StateStore {
  const position = createKeySlot(storage, POSITION_KEY, nonEmptyString);
  return {
    getPositionId: position.get,
    setPositionId: position.set,
    clearPositionId: position.clear,
  };
}

export function createSyncHistory(storage: KeyValueStorage): SyncHistory {
  return {
    async getLastSuccess() {
      const items = await storage.get([LAST_SUCCESS_AT_KEY, LAST_SUCCESS_SUMMARY_KEY]);
      return parseLastSuccess(items[LAST_SUCCESS_AT_KEY], items[LAST_SUCCESS_SUMMARY_KEY]);
    },
    async setLastSuccess(record) {
      await storage.set({
        [LAST_SUCCESS_AT_KEY]: record.at,
        [LAST_SUCCESS_SUMMARY_KEY]: record.summary,
      });
    },
  };
}

export function parseLastSuccess(at: unknown, summary: unknown): LastSuccess | null {
  if (typeof at !== 'string' || !parseableDateTime(at) || !isSummary(summary)) {
    return null;
  }
  return {
    at,
    summary: {
      created: summary.created,
      updated: summary.updated,
      restored: summary.restored,
      deleted: summary.deleted,
    },
  };
}

function isSummary(value: unknown): value is SyncSummary {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.created === 'number' &&
    Number.isFinite(record.created) &&
    typeof record.updated === 'number' &&
    Number.isFinite(record.updated) &&
    typeof record.restored === 'number' &&
    Number.isFinite(record.restored) &&
    typeof record.deleted === 'number' &&
    Number.isFinite(record.deleted)
  );
}

export function createSyncDiagnostics(storage: KeyValueStorage): SyncDiagnostics {
  const signInNotified = createKeySlot(storage, SIGN_IN_NOTIFIED_KEY, (value) => value === true);
  return {
    async getSignInNotified() {
      return (await signInNotified.get()) === true;
    },
    setSignInNotified: signInNotified.set,
    async getAttempts() {
      const items = await storage.get([SYNC_ATTEMPTS_KEY]);
      return parseAttempts(items[SYNC_ATTEMPTS_KEY]);
    },
    async setAttempts(attempts) {
      await storage.set({ [SYNC_ATTEMPTS_KEY]: [...attempts] });
    },
  };
}

export function createReauthTabs(storage: KeyValueStorage): {
  get(): Promise<number | null>;
  set(tabId: number): Promise<void>;
  clear(): Promise<void>;
} {
  return createKeySlot(storage, REAUTH_TAB_ID_KEY, (value) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null,
  );
}

function parseableDateTime(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

function parseAttempts(value: unknown): SyncAttempt[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const attempts: SyncAttempt[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.at !== 'string' || !parseableDateTime(record.at) || typeof record.outcome !== 'string') {
      continue;
    }
    if (record.sinceLastSuccessMs !== null && typeof record.sinceLastSuccessMs !== 'number') {
      continue;
    }
    attempts.push({
      at: record.at,
      sinceLastSuccessMs: record.sinceLastSuccessMs,
      outcome: record.outcome as SyncAttempt['outcome'],
    });
  }
  return attempts;
}

function parseStoredToken(items: Record<string, unknown>): StoredGoogleToken | null {
  const accessToken = items[GOOGLE_ACCESS_TOKEN_KEY];
  const expiresAt = items[GOOGLE_ACCESS_TOKEN_EXPIRES_KEY];
  if (typeof accessToken !== 'string' || accessToken.length === 0 || typeof expiresAt !== 'number') {
    return null;
  }
  const email = items[GOOGLE_EMAIL_KEY];
  return { accessToken, expiresAt, ...(typeof email === 'string' ? { email } : {}) };
}

function copyToken(token: StoredGoogleToken): StoredGoogleToken {
  return {
    accessToken: token.accessToken,
    expiresAt: token.expiresAt,
    ...(typeof token.email === 'string' ? { email: token.email } : {}),
  };
}

export function createTokenStore(storage: KeyValueStorage, initial?: Record<string, unknown>): TokenStore {
  const seeded = initial !== undefined;
  let cached = seeded ? parseStoredToken(initial) : null;
  return {
    async load() {
      if (seeded) {
        return cached;
      }
      return parseStoredToken(await storage.get([GOOGLE_ACCESS_TOKEN_KEY, GOOGLE_ACCESS_TOKEN_EXPIRES_KEY, GOOGLE_EMAIL_KEY]));
    },
    async save(token) {
      const stored = copyToken(token);
      await storage.set({
        [GOOGLE_ACCESS_TOKEN_KEY]: token.accessToken,
        [GOOGLE_ACCESS_TOKEN_EXPIRES_KEY]: token.expiresAt,
        [GOOGLE_EMAIL_KEY]: token.email ?? null,
      });
      if (seeded) {
        cached = stored;
      }
    },
    async clear() {
      await storage.set({
        [GOOGLE_ACCESS_TOKEN_KEY]: null,
        [GOOGLE_ACCESS_TOKEN_EXPIRES_KEY]: null,
        [GOOGLE_EMAIL_KEY]: null,
      });
      if (seeded) {
        cached = null;
      }
    },
  };
}

export function createCalendarIdStore(storage: KeyValueStorage): CalendarIdStore {
  const calendarId = createKeySlot(storage, SHIFT_CALENDAR_ID_KEY, nonEmptyString);
  return {
    load: calendarId.get,
    save: calendarId.set,
    clear: calendarId.clear,
  };
}
