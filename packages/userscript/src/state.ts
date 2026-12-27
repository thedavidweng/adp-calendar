import type { StateStore } from '@adp-calendar/core';

export const POSITION_KEY = 'positionId';
export const TIME_ZONE_KEY = 'timeZone';

const STATE_CHANNEL = 'adp-calendar-gm-state';

export interface GmValueStore {
  getValue(key: string): unknown | Promise<unknown>;
  setValue(key: string, value: unknown): void | Promise<void>;
}

export interface GmStateMessage {
  key: typeof POSITION_KEY | typeof TIME_ZONE_KEY;
}

export interface GmStateSync {
  send(message: GmStateMessage): void;
  listen(listener: (message: GmStateMessage) => void): void;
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

function isGmStateMessage(value: unknown): value is GmStateMessage {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const key = (value as { key?: unknown }).key;
  return key === POSITION_KEY || key === TIME_ZONE_KEY;
}

export function createGmStateSync(): GmStateSync | null {
  if (typeof BroadcastChannel === 'undefined') {
    return null;
  }
  try {
    const channel = new BroadcastChannel(STATE_CHANNEL);
    return {
      send(message) {
        channel.postMessage(message);
      },
      listen(listener) {
        channel.addEventListener('message', (event) => {
          if (isGmStateMessage(event.data)) {
            listener(event.data);
          }
        });
      },
    };
  } catch {
    return null;
  }
}

export function createGmState(gm: GmValueStore, sync: GmStateSync | null = null): GmState {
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
  const cacheTimeZone = (value: unknown): void => {
    cachedTimeZone = value;
    timeZoneCached = true;
  };

  sync?.listen((message) => {
    if (message.key === POSITION_KEY) {
      positionCached = false;
      positionRevision += 1;
    } else {
      timeZoneCached = false;
      timeZoneRevision += 1;
    }
  });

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
      cachePosition(positionId);
      positionRevision += 1;
      sync?.send({ key: POSITION_KEY });
    },
    async clearPositionId() {
      await gm.setValue(POSITION_KEY, null);
      cachePosition(null);
      positionRevision += 1;
      sync?.send({ key: POSITION_KEY });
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
      cacheTimeZone(trimmed);
      timeZoneRevision += 1;
      sync?.send({ key: TIME_ZONE_KEY });
    },
  };
}

export function createPositionClearGuard(state: StateStore): StateStore {
  let readPositionId: string | null = null;
  return {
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
