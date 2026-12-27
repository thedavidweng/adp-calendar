import { describe, expect, it } from 'vitest';
import { createGmState, createPositionClearGuard, registerTimeZoneMenu, TIME_ZONE_KEY } from '../src/state.ts';

function memoryGm() {
  const values = new Map<string, unknown>();
  const listeners = new Map<string, Set<(value: unknown) => void>>();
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
      for (const listener of listeners.get(key) ?? []) {
        listener(value);
      }
    },
    addValueChangeListener(key: string, listener: (value: unknown) => void) {
      const keyListeners = listeners.get(key) ?? new Set<(value: unknown) => void>();
      keyListeners.add(listener);
      listeners.set(key, keyListeners);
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
    const first = createGmState(gm);
    const second = createGmState(gm);

    expect(await first.getPositionId()).toBeNull();
    expect(await first.getTimeZone('America/Vancouver')).toBe('America/Vancouver');
    expect(gm.gets).toBe(2);

    await second.setPositionId('POS-0002');
    await second.setTimeZone('America/Toronto');

    expect(await first.getPositionId()).toBe('POS-0002');
    expect(await first.getTimeZone('America/Vancouver')).toBe('America/Toronto');
    expect(gm.gets).toBe(2);

    await second.clearPositionId();
    expect(await first.getPositionId()).toBeNull();
    expect(gm.gets).toBe(2);
  });

  it('keeps a listener update that arrives during the first storage read', async () => {
    const gm = memoryGm();
    gm.values.set('positionId', 'POS-OLD');
    const firstGet = gm.getValue;
    let releaseRead: (value: unknown) => void = () => undefined;
    let firstRead = true;
    gm.getValue = async (key: string) => {
      if (key === 'positionId' && firstRead) {
        firstRead = false;
        return new Promise((resolve) => {
          releaseRead = resolve;
        });
      }
      return firstGet.call(gm, key);
    };
    const first = createGmState(gm);
    const second = createGmState(gm);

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

  it('passes Position revisions through the clear guard', async () => {
    const gm = memoryGm();
    const state = createGmState(gm);
    const guarded = createPositionClearGuard(state);

    const before = guarded.positionRevision?.();
    await createGmState(gm).setPositionId('POS-0002');
    expect(guarded.positionRevision?.()).toBe((before ?? 0) + 1);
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
