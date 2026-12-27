import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { createPageAdpSource, extensionStorage } from '../browser/extension-storage.ts';
import { authorizeGoogle, readGoogleEmail } from '../google-auth.ts';
import { createGoogleShiftCalendar } from '../google-calendar.ts';
import { extensionCommand, ONBOARDING_PAGE } from '../onboarding.ts';
import { ADP_MY_SCHEDULE_URL, openSignInFromNotification, reauthSyncRequest } from '../reauth.ts';
import { runExtensionSync } from '../run-sync.ts';
import {
  GOOGLE_SIGNED_OUT_KEY,
  TIME_ZONE_KEY,
  effectiveTimeZone,
  maybeOpenInstallPage,
  revokeGoogleAccessToken,
  signOutGoogle,
} from '../settings.ts';
import {
  GOOGLE_ACCESS_TOKEN_EXPIRES_KEY,
  GOOGLE_ACCESS_TOKEN_KEY,
  GOOGLE_EMAIL_KEY,
  LAST_SUCCESS_AT_KEY,
  LAST_SUCCESS_SUMMARY_KEY,
  POSITION_KEY,
  REAUTH_TAB_ID_KEY,
  SHIFT_CALENDAR_ID_KEY,
  SIGN_IN_NOTIFIED_KEY,
  SYNC_ATTEMPTS_KEY,
  createCalendarIdStore,
  createReauthTabs,
  createSnapshotStorage,
  createStoredState,
  createSyncDiagnostics,
  createSyncHistory,
  createTokenStore,
  type KeyValueStorage,
} from '../storage.ts';
import { noticeForClick, noticeForSyncResult, REPORT_ISSUE_URL } from '../sync-status.ts';
import { createSyncQueue, ensureDailySyncAlarm, syncRequestFor } from '../sync-trigger.ts';

const SYNC_STORAGE_KEYS = [
  REAUTH_TAB_ID_KEY,
  GOOGLE_SIGNED_OUT_KEY,
  TIME_ZONE_KEY,
  GOOGLE_ACCESS_TOKEN_KEY,
  GOOGLE_ACCESS_TOKEN_EXPIRES_KEY,
  GOOGLE_EMAIL_KEY,
  LAST_SUCCESS_AT_KEY,
  LAST_SUCCESS_SUMMARY_KEY,
  POSITION_KEY,
  SHIFT_CALENDAR_ID_KEY,
  SIGN_IN_NOTIFIED_KEY,
  SYNC_ATTEMPTS_KEY,
] as const;

type SyncStorageSnapshot = {
  storage: KeyValueStorage;
  items: Record<string, unknown>;
};

export default defineBackground(() => {
  const enqueue = createSyncQueue();
  void ensureDailySyncAlarm(browser.alarms);
  browser.runtime.onInstalled.addListener((details) => {
    void maybeOpenInstallPage(details.reason, {
      storage: extensionStorage(),
      pageUrl: browser.runtime.getURL(ONBOARDING_PAGE),
      open(url) {
        return browser.tabs.create({ url });
      },
    });
  });
  // Tab ids do not survive a browser restart, and a reused id must not force Sync.
  browser.runtime.onStartup.addListener(() => {
    void createReauthTabs(extensionStorage()).clear();
  });

  browser.alarms.onAlarm.addListener((alarm) => {
    const request = syncRequestFor({ alarmName: alarm.name });
    if (!request) {
      return;
    }
    void enqueue(() => syncDeps(request.forced).then((deps) => runExtensionSync(deps)).then(notifyOutcome)).catch(
      () => undefined,
    );
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const command = extensionCommand(message);
    if (!command) {
      return;
    }
    if (command.type === 'sign-out-google') {
      void enqueue(() => signOutGoogle(extensionStorage(), (token) => revokeGoogleAccessToken(fetch, token)))
        .then((revoked) => sendResponse({ ok: revoked }), () => sendResponse({ ok: false }));
      return true;
    }
    if (command.type === 'connect-google') {
      void enqueue(() => connectGoogle()).then(sendResponse, () => {
        sendResponse({ ok: false, reason: 'google-auth' });
      });
      return true;
    }
    const request = { forced: command.forced };
    const pending = enqueue(() => runSignaledSync(request, sender.tab?.id));
    if (!request.forced) {
      void pending.catch(() => undefined);
      return;
    }
    void pending.then(
      (result) => {
        sendResponse(result);
      },
      () => {
        sendResponse({ ok: false, reason: 'sync-failed' });
      },
    );
    return true;
  });

  browser.notifications.onClicked.addListener((notificationId) => {
    const notice = noticeForClick(notificationId);
    if (!notice) {
      return;
    }
    if (notice.click === 'remember-sign-in') {
      void openSignInFromNotification(notificationId, {
        async createTab(url) {
          const tab = await browser.tabs.create({ url });
          if (typeof tab.id !== 'number') {
            throw new Error('missing tab id');
          }
          return tab.id;
        },
        rememberTab(tabId) {
          return createReauthTabs(extensionStorage()).set(tabId);
        },
      });
      return;
    }
    if (notice.click === 'open-workforce') {
      void browser.tabs.create({ url: ADP_MY_SCHEDULE_URL });
      return;
    }
    if (notice.click === 'report-issue') {
      void browser.tabs.create({ url: REPORT_ISSUE_URL });
    }
  });
});

async function runSignaledSync(request: { forced: boolean }, senderTabId: number | undefined) {
  const snapshot = await readSyncStorage();
  const tabs = createReauthTabs(snapshot.storage);
  const decision = reauthSyncRequest(request, senderTabId, await tabs.get());
  if (decision?.clearReauthTab) {
    await tabs.clear();
  }
  const result = await runExtensionSync(await syncDeps(decision?.forced ?? request.forced, snapshot));
  await notifyOutcome(result);
  return result;
}

async function notifyOutcome(result: { ok: boolean; reason?: string }): Promise<void> {
  const notice = noticeForSyncResult(result);
  if (!notice) {
    return;
  }
  try {
    await browser.notifications.create(notice.id, {
      type: 'basic',
      iconUrl: browser.runtime.getURL('/icon-128.png'),
      title: browser.i18n.getMessage('extName'),
      message: browser.i18n.getMessage(notice.messageKey),
    });
  } catch {
    // The Sync outcome is already decided. A notification failure must not hide it.
  }
}

async function connectGoogle() {
  const storage = extensionStorage();
  const initial = await storage.get([GOOGLE_ACCESS_TOKEN_KEY, GOOGLE_ACCESS_TOKEN_EXPIRES_KEY, GOOGLE_EMAIL_KEY]);
  const tokens = createTokenStore(storage, initial);
  const previous = await tokens.load();
  const result = await authorizeGoogle({
    ...googleSession(storage, tokens),
    now: Date.now(),
    interactive: true,
  });
  if (result.ok) {
    const connected = await tokens.load();
    const resetCalendar = previous !== null && previous.email !== connected?.email;
    await storage.set({
      ...(resetCalendar
        ? {
            [SHIFT_CALENDAR_ID_KEY]: null,
            [LAST_SUCCESS_AT_KEY]: null,
            [LAST_SUCCESS_SUMMARY_KEY]: null,
          }
        : {}),
      [GOOGLE_SIGNED_OUT_KEY]: false,
    });
  }
  return result;
}

function googleSession(storage: ReturnType<typeof extensionStorage>, tokens = createTokenStore(storage)) {
  return {
    clientId: googleClientId(),
    redirectUri: browser.identity.getRedirectURL(),
    tokens,
    readEmail: (token: string) => readGoogleEmail(fetch, token),
    launch: (url: string, interactive: boolean) => browser.identity.launchWebAuthFlow({ url, interactive }),
  };
}

async function readSyncStorage(): Promise<SyncStorageSnapshot> {
  const storage = extensionStorage();
  const fetched = await storage.get(SYNC_STORAGE_KEYS);
  const items: Record<string, unknown> = {};
  for (const key of SYNC_STORAGE_KEYS) {
    items[key] = key in fetched ? fetched[key] : null;
  }
  return { storage: createSnapshotStorage(storage, items), items };
}

async function syncDeps(forced: boolean, snapshot?: SyncStorageSnapshot) {
  const { storage, items } = snapshot ?? (await readSyncStorage());
  return {
    forced,
    signedOut: items[GOOGLE_SIGNED_OUT_KEY] === true,
    ...googleSession(storage, createTokenStore(storage, items)),
    now: () => new Date(),
    state: createStoredState(storage),
    history: createSyncHistory(storage),
    diagnostics: createSyncDiagnostics(storage),
    adp: createPageAdpSource(),
    timeZone: effectiveTimeZone(items[TIME_ZONE_KEY], Intl.DateTimeFormat().resolvedOptions().timeZone),
    openCalendar: (accessToken: string) =>
      createGoogleShiftCalendar(fetch, accessToken, createCalendarIdStore(storage)),
  };
}

function googleClientId(): string {
  const value = import.meta.env.WXT_GOOGLE_OAUTH_CLIENT_ID;
  return typeof value === 'string' ? value.trim() : '';
}
