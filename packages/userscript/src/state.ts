import type { StateStore } from '@adp-calendar/core';

export const POSITION_KEY = 'positionId';
export const TIME_ZONE_KEY = 'timeZone';

export interface GmValueStore {
  getValue(key: string): unknown | Promise<unknown>;
  setValue(key: string, value: unknown): void | Promise<void>;
}

export interface GmState extends StateStore {
  getTimeZone(browserZone: string): Promise<string>;
  setTimeZone(timeZone: string): Promise<void>;
}

export function configuredTimeZone(stored: unknown, browserZone: string): string {
  if (typeof stored !== 'string') {
    return browserZone;
  }
  const trimmed = stored.trim();
  return trimmed.length > 0 ? trimmed : browserZone;
}

export function createGmState(gm: GmValueStore): GmState {
  let positionCached = false;
  let cachedPositionId: string | null = null;
  let timeZoneCached = false;
  let cachedTimeZone: unknown = null;
  return {
    async getPositionId() {
      if (!positionCached) {
        const value = await gm.getValue(POSITION_KEY);
        cachedPositionId = typeof value === 'string' && value.length > 0 ? value : null;
        positionCached = true;
      }
      return cachedPositionId;
    },
    async setPositionId(positionId) {
      await gm.setValue(POSITION_KEY, positionId);
      cachedPositionId = positionId;
      positionCached = true;
    },
    async clearPositionId() {
      await gm.setValue(POSITION_KEY, null);
      cachedPositionId = null;
      positionCached = true;
    },
    async getTimeZone(browserZone) {
      if (!timeZoneCached) {
        cachedTimeZone = await gm.getValue(TIME_ZONE_KEY);
        timeZoneCached = true;
      }
      return configuredTimeZone(cachedTimeZone, browserZone);
    },
    async setTimeZone(timeZone) {
      const trimmed = timeZone.trim();
      await gm.setValue(TIME_ZONE_KEY, trimmed);
      cachedTimeZone = trimmed;
      timeZoneCached = true;
    },
  };
}

export function registerTimeZoneMenu(deps: {
  caption: string;
  prompt: string;
  registerCommand(caption: string, onClick: () => void): void;
  getStored(): unknown | Promise<unknown>;
  setStored(value: string): void | Promise<void>;
  ask(message: string, current: string): string | null;
  browserZone(): string;
}): void {
  deps.registerCommand(deps.caption, () => {
    void (async () => {
      const browserZone = deps.browserZone();
      const current = configuredTimeZone(await deps.getStored(), browserZone);
      const next = deps.ask(deps.prompt, current === browserZone ? '' : current);
      if (next === null) {
        return;
      }
      await deps.setStored(next.trim());
    })();
  });
}
