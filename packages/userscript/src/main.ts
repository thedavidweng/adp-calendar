import { calendarPositionRequest, captureCalendarPosition, createPageAdpSource, exportSchedule } from '@adp-calendar/core';
import { GM_addValueChangeListener, GM_getValue, GM_registerMenuCommand, GM_setValue, unsafeWindow } from 'vite-plugin-monkey/dist/client';
import { createIframeScan, downloadText, iframeSrcs, mountPanel } from './dom.ts';
import { t } from './i18n.ts';
import { readPageResponse } from './page-fetch.ts';
import { startUserscript } from './shell.ts';
import { TIME_ZONE_KEY, createGmState, createPositionClearGuard, registerTimeZoneMenu } from './state.ts';

const state = createGmState(
  {
    getValue: (key) => GM_getValue(key, null),
    setValue: (key, value) => {
      GM_setValue(key, value);
    },
    addValueChangeListener: (key, listener) => {
      GM_addValueChangeListener(key, (_name, _oldValue, newValue) => {
        listener(newValue);
      });
    },
  },
);

function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

const pageFetch = unsafeWindow.fetch.bind(unsafeWindow);

const ui = startUserscript({
  dom: {
    iframeSrcs: () => iframeSrcs(document),
    mountPanel: (view, onExport, onMessageDismiss) => mountPanel(view, onExport, t('close'), onMessageDismiss),
    download: downloadText,
  },
  state,
  runExport: async () =>
    exportSchedule({
      adp: createPageAdpSource((url) => readPageResponse(pageFetch, url)),
      clock: { now: () => new Date() },
      state: createPositionClearGuard(state),
      timeZone: await state.getTimeZone(browserTimeZone()),
    }),
});

GM_registerMenuCommand(t('exportMenu'), () => {
  void ui.exportNow();
});

registerTimeZoneMenu({
  caption: t('timeZoneMenu'),
  prompt: t('timeZonePrompt'),
  registerCommand(caption, onClick) {
    GM_registerMenuCommand(caption, onClick);
  },
  getStored: () => GM_getValue(TIME_ZONE_KEY, null),
  setStored: (value) => state.setTimeZone(value),
  ask: (message, current) => window.prompt(message, current),
  browserZone: browserTimeZone,
});

const scan = createIframeScan(
  () => iframeSrcs(document),
  (srcs) => {
    void ui.rescan(srcs);
  },
);
scan();

let rescanQueued = false;
const observer = new MutationObserver((records) => {
  const scheduleRelevant = records.some(
    (record) =>
      record.type === 'childList' ||
      (record.attributeName === 'src' && record.target instanceof Element && record.target.tagName === 'IFRAME'),
  );
  if (!scheduleRelevant || rescanQueued) {
    return;
  }
  rescanQueued = true;
  window.setTimeout(() => {
    rescanQueued = false;
    scan();
  }, 200);
});
const root = document.documentElement;
if (root) {
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src'],
  });
}

// The current ADP Calendar has no schedule iframe. Its own Position lookup names the selected Position.
const seenRequests = new Set<string>();
let capture = Promise.resolve();
new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) {
    if (!calendarPositionRequest(entry.name) || seenRequests.has(entry.name)) continue;
    seenRequests.add(entry.name);
    capture = capture
      .then(async () => {
        if (await captureCalendarPosition(entry.name, state, pageFetch)) await ui.positionObserved();
      })
      .catch((error: unknown) => {
        console.error('ADP Schedule Export: Calendar Position capture failed', error);
      });
  }
}).observe({ type: 'resource', buffered: true });
