import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { extensionStorage } from '../browser/extension-storage.ts';
import { capturePosition } from '../capture-position.ts';
import { calendarPositionRequest, captureCalendarPosition } from '@adp-calendar/core/calendar-position';
import { readPositionId } from '@adp-calendar/core/position';
import { createStoredState, POSITION_KEY } from '../storage.ts';
import { PAGE_LOAD_MESSAGE } from '../sync-trigger.ts';

export default defineContentScript({
  matches: ['https://workforcenow.adp.com/*'],
  runAt: 'document_idle',
  main() {
    void browser.runtime.sendMessage({ type: PAGE_LOAD_MESSAGE }).catch(() => undefined);
    const state = createStoredState(extensionStorage());
    let lastSrcs: string | null = null;
    let lastCapturedPosition: string | null = null;
    browser.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') {
        return;
      }
      const change = changes[POSITION_KEY];
      if (change && change.newValue !== lastCapturedPosition) {
        lastCapturedPosition = null;
      }
    });
    const scan = () => {
      const frames = document.getElementsByTagName('iframe');
      const srcs: string[] = [];
      for (let index = 0; index < frames.length; index += 1) {
        const frame = frames.item(index);
        if (frame) {
          srcs.push(frame.src);
        }
      }
      const joinedSrcs = srcs.join('\u001f');
      if (joinedSrcs === lastSrcs) {
        return;
      }
      lastSrcs = joinedSrcs;
      const positionId = readPositionId(srcs);
      if (positionId !== null && positionId === lastCapturedPosition) {
        return;
      }
      void capturePosition(srcs, state).then((captured) => {
        if (captured) {
          lastCapturedPosition = captured;
        }
      });
    };
    let scanTimer: number | undefined;
    const scheduleScan = () => {
      if (scanTimer !== undefined) {
        return;
      }
      scanTimer = window.setTimeout(() => {
        scanTimer = undefined;
        scan();
      }, 200);
    };
    scan();
    const seenRequests = new Set<string>();
    let capture = Promise.resolve();
    const observeCalendar = (entries: readonly PerformanceEntry[]) => {
      for (const entry of entries) {
        if (!calendarPositionRequest(entry.name) || seenRequests.has(entry.name)) continue;
        seenRequests.add(entry.name);
        capture = capture.then(async () => {
          const position = await captureCalendarPosition(entry.name, state, fetch);
          if (position) {
            lastCapturedPosition = position;
            await browser.runtime.sendMessage({ type: PAGE_LOAD_MESSAGE });
          }
        }).catch((error: unknown) => { console.error('ADP Shifts: Calendar Position capture failed', error); });
      }
    };
    const resources = new PerformanceObserver((list) => observeCalendar(list.getEntries()));
    resources.observe({ type: 'resource', buffered: true });
    const root = document.documentElement;
    if (!root) {
      return;
    }
    const scanForMutations = (mutations: MutationRecord[]) => {
      for (const mutation of mutations) {
        if (mutation.type !== 'attributes' || mutation.target instanceof HTMLIFrameElement) {
          scheduleScan();
          return;
        }
      }
    };
    new MutationObserver(scanForMutations).observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src'],
    });
  },
});
