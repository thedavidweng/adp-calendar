import type { LastSuccess, StateStore, SyncAttempt, SyncDiagnostics, SyncHistory, SyncSummary } from '@adp-calendar/core';
import type { TokenStore } from './google-auth.ts';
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
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at)) || !isSummary(summary)) {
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
  return (['created', 'updated', 'restored', 'deleted'] as const).every(
    (key) => typeof record[key] === 'number' && Number.isFinite(record[key]),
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
      await storage.set({ [SYNC_ATTEMPTS_KEY]: attempts.map(copyAttempt) });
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

function parseAttempts(value: unknown): SyncAttempt[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null) {
      return [];
    }
    const record = item as Record<string, unknown>;
    if (typeof record.at !== 'string' || Number.isNaN(Date.parse(record.at)) || typeof record.outcome !== 'string') {
      return [];
    }
    if (record.sinceLastSuccessMs !== null && typeof record.sinceLastSuccessMs !== 'number') {
      return [];
    }
    return [
      {
        at: record.at,
        sinceLastSuccessMs: record.sinceLastSuccessMs,
        outcome: record.outcome as SyncAttempt['outcome'],
      },
    ];
  });
}

function copyAttempt(attempt: SyncAttempt): SyncAttempt {
  return {
    at: attempt.at,
    sinceLastSuccessMs: attempt.sinceLastSuccessMs,
    outcome: attempt.outcome,
  };
}

export function createTokenStore(storage: KeyValueStorage): TokenStore {
  return {
    async load() {
      const items = await storage.get([GOOGLE_ACCESS_TOKEN_KEY, GOOGLE_ACCESS_TOKEN_EXPIRES_KEY, GOOGLE_EMAIL_KEY]);
      const accessToken = items[GOOGLE_ACCESS_TOKEN_KEY];
      const expiresAt = items[GOOGLE_ACCESS_TOKEN_EXPIRES_KEY];
      if (typeof accessToken !== 'string' || accessToken.length === 0 || typeof expiresAt !== 'number') {
        return null;
      }
      const email = items[GOOGLE_EMAIL_KEY];
      return { accessToken, expiresAt, ...(typeof email === 'string' ? { email } : {}) };
    },
    async save(token) {
      await storage.set({
        [GOOGLE_ACCESS_TOKEN_KEY]: token.accessToken,
        [GOOGLE_ACCESS_TOKEN_EXPIRES_KEY]: token.expiresAt,
        [GOOGLE_EMAIL_KEY]: token.email ?? null,
      });
    },
    async clear() {
      await storage.set({
        [GOOGLE_ACCESS_TOKEN_KEY]: null,
        [GOOGLE_ACCESS_TOKEN_EXPIRES_KEY]: null,
        [GOOGLE_EMAIL_KEY]: null,
      });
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
