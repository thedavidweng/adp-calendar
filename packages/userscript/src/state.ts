import type { StateStore } from '@adp-calendar/core';

export const POSITION_KEY = 'positionId';
export const TIME_ZONE_KEY = 'timeZone';

export interface GmValueStore {
  getValue(key: string): unknown | Promise<unknown>;
  setValue(key: string, value: unknown): void | Promise<void>;
  addValueChangeListener?(key: string, listener: (value: unknown) => void): unknown;
}

export interface GmState extends StateStore {
  positionRevision(): number;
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
  let positionRevision = 0;
  let timeZoneCached = false;
  let cachedTimeZone: unknown = null;
  let timeZoneRevision = 0;

  const cachePosition = (value: unknown): void => {
    cachedPositionId = typeof value === 'string' && value.length > 0 ? value : null;
    positionCached = true;
  };
  const updatePosition = (value: unknown): void => {
    cachePosition(value);
    positionRevision += 1;
  };
  const cacheTimeZone = (value: unknown): void => {
    cachedTimeZone = value;
    timeZoneCached = true;
  };
  const updateTimeZone = (value: unknown): void => {
    cacheTimeZone(value);
    timeZoneRevision += 1;
  };

  gm.addValueChangeListener?.(POSITION_KEY, updatePosition);
  gm.addValueChangeListener?.(TIME_ZONE_KEY, updateTimeZone);

  return {
    positionRevision() {
      return positionRevision;
    },
    async getPositionId() {
      while (!positionCached) {
        const revision = positionRevision;
        const value = await gm.getValue(POSITION_KEY);
        if (revision === positionRevision) {
          cachePosition(value);
        }
      }
      return cachedPositionId;
    },
    async setPositionId(positionId) {
      await gm.setValue(POSITION_KEY, positionId);
      updatePosition(positionId);
    },
    async clearPositionId() {
      await gm.setValue(POSITION_KEY, null);
      updatePosition(null);
    },
    async getTimeZone(browserZone) {
      while (!timeZoneCached) {
        const revision = timeZoneRevision;
        const value = await gm.getValue(TIME_ZONE_KEY);
        if (revision === timeZoneRevision) {
          cacheTimeZone(value);
        }
      }
      return configuredTimeZone(cachedTimeZone, browserZone);
    },
    async setTimeZone(timeZone) {
      const trimmed = timeZone.trim();
      await gm.setValue(TIME_ZONE_KEY, trimmed);
      updateTimeZone(trimmed);
    },
  };
}

export function createPositionClearGuard(
  state: StateStore & { positionRevision?(): number },
): StateStore & { positionRevision?(): number } {
  let readPositionId: string | null = null;
  const guarded: StateStore & { positionRevision?(): number } = {
    async getPositionId() {
      readPositionId = await state.getPositionId();
      return readPositionId;
    },
    async setPositionId(positionId) {
      await state.setPositionId(positionId);
    },
    async clearPositionId() {
      if ((await state.getPositionId()) === readPositionId) {
        await state.clearPositionId();
      }
    },
  };
  if (state.positionRevision) {
    const revision = state.positionRevision.bind(state);
    guarded.positionRevision = () => revision();
  }
  return guarded;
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
