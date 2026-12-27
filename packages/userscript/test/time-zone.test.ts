import { describe, expect, it } from 'vitest';
import { createGmState, createPositionClearGuard, registerTimeZoneMenu, TIME_ZONE_KEY, type GmStateMessage } from '../src/state.ts';

function memoryGm() {
  const values = new Map<string, unknown>();
  return {
    values,
    gets: 0,
    sets: 0,
    async getValue(key: string) {
      this.gets += 1;
      return values.has(key) ? values.get(key) : null;
    },
    async setValue(key: string, value: unknown) {
      this.sets += 1;
      values.set(key, value);
    },
  };
}

function memorySyncHub() {
  const endpoints: Array<{ listener?: (message: GmStateMessage) => void }> = [];
  return {
    create() {
      const endpoint: { listener?: (message: GmStateMessage) => void } = {};
      endpoints.push(endpoint);
      return {
        send(message: GmStateMessage) {
          for (const other of endpoints) {
            if (other !== endpoint) {
              other.listener?.(message);
            }
          }
        },
        listen(listener: (message: GmStateMessage) => void) {
          endpoint.listener = listener;
        },
      };
    },
  };
}

describe('time zone override', () => {
  it('caches Position and time zone reads after the first access', async () => {
    const gm = memoryGm();
    const state = createGmState(gm);

    expect(await state.getPositionId()).toBeNull();
    expect(await state.getPositionId()).toBeNull();
    expect(gm.gets).toBe(1);

    expect(await state.getTimeZone('America/Vancouver')).toBe('America/Vancouver');
    expect(await state.getTimeZone('America/Vancouver')).toBe('America/Vancouver');
    expect(gm.gets).toBe(2);

    await state.setPositionId('POS-0001');
    expect(await state.getPositionId()).toBe('POS-0001');
    await state.clearPositionId();
    expect(await state.getPositionId()).toBeNull();
    await state.setTimeZone('America/Toronto');
    expect(await state.getTimeZone('America/Vancouver')).toBe('America/Toronto');
    expect(gm.gets).toBe(2);
  });

  it('treats writes as cached values without rereading storage', async () => {
    const gm = memoryGm();
    const state = createGmState(gm);

    await state.setPositionId('POS-0001');
    await state.setTimeZone('America/Toronto');
    expect(await state.getPositionId()).toBe('POS-0001');
    expect(await state.getTimeZone('America/Vancouver')).toBe('America/Toronto');
    expect(gm.gets).toBe(0);
  });

  it('syncs cached values across state instances', async () => {
    const gm = memoryGm();
    const hub = memorySyncHub();
    const first = createGmState(gm, hub.create());
    const second = createGmState(gm, hub.create());

    expect(await first.getPositionId()).toBeNull();
    expect(await first.getTimeZone('America/Vancouver')).toBe('America/Vancouver');
    expect(gm.gets).toBe(2);

    await second.setPositionId('POS-0002');
    await second.setTimeZone('America/Toronto');

    expect(await first.getPositionId()).toBe('POS-0002');
    expect(await first.getTimeZone('America/Vancouver')).toBe('America/Toronto');
    expect(gm.gets).toBe(4);

    await second.clearPositionId();
    expect(await first.getPositionId()).toBeNull();
    expect(gm.gets).toBe(5);
  });

  it('rereads a value invalidated during the first storage read', async () => {
    const values = new Map<string, unknown>([['positionId', 'POS-OLD']]);
    let releaseRead: (value: unknown) => void = () => undefined;
    let firstRead = true;
    const gm = {
      async getValue(key: string) {
        if (key === 'positionId' && firstRead) {
          firstRead = false;
          return new Promise((resolve) => {
            releaseRead = resolve;
          });
        }
        return values.get(key) ?? null;
      },
      async setValue(key: string, value: unknown) {
        values.set(key, value);
      },
    };
    const hub = memorySyncHub();
    const first = createGmState(gm, hub.create());
    const second = createGmState(gm, hub.create());

    const read = first.getPositionId();
    await second.setPositionId('POS-NEW');
    releaseRead('POS-OLD');

    expect(await read).toBe('POS-NEW');
  });

  it('only clears the Position read for an export', async () => {
    const gm = memoryGm();
    const state = createGmState(gm);
    const guarded = createPositionClearGuard(state);

    await state.setPositionId('POS-0001');
    expect(await guarded.getPositionId()).toBe('POS-0001');
    await state.setPositionId('POS-0002');
    await guarded.clearPositionId();
    expect(await state.getPositionId()).toBe('POS-0002');

    expect(await guarded.getPositionId()).toBe('POS-0002');
    await guarded.clearPositionId();
    expect(await state.getPositionId()).toBeNull();
  });

  it('uses the browser zone until a non-blank override is stored', async () => {
    const gm = memoryGm();
    const state = createGmState(gm);

    expect(await state.getTimeZone('America/Vancouver')).toBe('America/Vancouver');
    await state.setTimeZone('  America/Toronto  ');
    expect(await state.getTimeZone('America/Vancouver')).toBe('America/Toronto');
    await state.setTimeZone('   ');
    expect(await state.getTimeZone('America/Vancouver')).toBe('America/Vancouver');
  });

  it('stores a menu override and ignores cancel', async () => {
    const gm = memoryGm();
    const command: { run: (() => void) | null } = { run: null };
    let promptValue: string | null = 'America/Toronto';
    registerTimeZoneMenu({
      caption: 'Set time zone',
      prompt: 'IANA time zone for exported events. Leave blank to use the browser zone.',
      registerCommand(_caption, onClick) {
        command.run = onClick;
      },
      getStored: () => gm.getValue(TIME_ZONE_KEY),
      setStored: (value) => gm.setValue(TIME_ZONE_KEY, value),
      ask: () => promptValue,
      browserZone: () => 'America/Vancouver',
    });

    command.run?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gm.values.get(TIME_ZONE_KEY)).toBe('America/Toronto');

    promptValue = null;
    command.run?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gm.values.get(TIME_ZONE_KEY)).toBe('America/Toronto');

    promptValue = '   ';
    command.run?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gm.values.get(TIME_ZONE_KEY)).toBe('');
    expect(await createGmState(gm).getTimeZone('America/Vancouver')).toBe('America/Vancouver');
  });
});
