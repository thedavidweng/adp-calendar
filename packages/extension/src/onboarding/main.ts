import { browser } from 'wxt/browser';
import { extensionStorage } from '../browser/extension-storage.ts';
import { CONNECT_GOOGLE_MESSAGE, SIGN_OUT_GOOGLE_MESSAGE, onboardingStep, type OnboardingMessageKey, type OnboardingStep } from '../onboarding.ts';
import { ADP_MY_SCHEDULE_URL } from '../reauth.ts';
import {
  ONBOARDING_STORAGE_KEYS,
  disconnectExtension,
  readOnboardingProgress,
  revokeGoogleAccessToken,
  saveTimeZone,
  type OnboardingProgress,
} from '../settings.ts';
import { createTokenStore } from '../storage.ts';
import { isPopupSyncResult, syncStatusText, type MessageKey } from '../sync-status.ts';
import { openSyncPopup } from '../open-sync-popup.ts';

const openAdp = required('#open-adp', HTMLButtonElement);
const adpConfirmed = required('#adp-confirmed', HTMLElement);
const googleSignOut = required('#google-sign-out', HTMLButtonElement);
const useBrowserTimeZone = required('#use-browser-time-zone', HTMLButtonElement);
const openSchedule = required('#open-schedule', HTMLButtonElement);
const positionCaptured = required('#position-captured', HTMLElement);
const connectGoogle = required('#connect-google', HTMLButtonElement);
const googleConnected = required('#google-connected', HTMLElement);
const googleStatus = required('#google-status', HTMLElement);
const firstSync = required('#first-sync', HTMLButtonElement);
const syncDone = required('#sync-done', HTMLElement);
const syncStatus = required('#sync-status', HTMLElement);
const done = required('#done', HTMLElement);
const timeZoneInput = required('#time-zone', HTMLSelectElement);
const saveTimeZoneButton = required('#save-time-zone', HTMLButtonElement);
const timeZoneStatus = required('#time-zone-status', HTMLElement);
const disconnectButton = required('#disconnect', HTMLButtonElement);
const disconnectStatus = required('#disconnect-status', HTMLElement);

const storage = extensionStorage();
const stepItems = [...document.querySelectorAll<HTMLElement>('#steps > li')];
const onboardingKeys = new Set<string>(ONBOARDING_STORAGE_KEYS);
let timeZoneDirty = false;

function translate(key: OnboardingMessageKey | MessageKey, substitution?: string | string[]): string {
  return substitution === undefined ? browser.i18n.getMessage(key) : browser.i18n.getMessage(key, substitution);
}

function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

document.title = translate('onboardingTitle');
required('#title', HTMLElement).textContent = document.title;

const STATIC_TEXT: ReadonlyArray<[HTMLElement, OnboardingMessageKey | MessageKey]> = [
  [required('#adp-title', HTMLElement), 'adpSignedInTitle'],
  [required('#adp-body', HTMLElement), 'adpSignedInBody'],
  [openAdp, 'openAdpSignIn'],
  [adpConfirmed, 'adpAccessConfirmed'],
  [googleSignOut, 'googleSignOut'],
  [useBrowserTimeZone, 'useBrowserTimeZone'],
  [required('#calendar-guide-caption', HTMLElement), 'calendarGuideCaption'],
  [required('#calendar-nav', HTMLElement), 'calendarNav'],
  [required('#things-to-do-nav', HTMLElement), 'thingsToDoNav'],
  [required('#schedule-title', HTMLElement), 'myScheduleTitle'],
  [required('#schedule-body', HTMLElement), 'myScheduleBody'],
  [openSchedule, 'openWorkforceNow'],
  [positionCaptured, 'positionCaptured'],
  [required('#google-title', HTMLElement), 'connectGoogleTitle'],
  [required('#google-body', HTMLElement), 'connectGoogleBody'],
  [connectGoogle, 'connectGoogle'],
  [required('#sync-title', HTMLElement), 'firstSyncTitle'],
  [required('#sync-body', HTMLElement), 'firstSyncBody'],
  [firstSync, 'runFirstSync'],
  [syncDone, 'firstSyncDone'],
  [done, 'onboardingDone'],
  [required('#settings-title', HTMLElement), 'settingsTitle'],
  [required('#time-zone-label', HTMLElement), 'timeZoneLabel'],
  [required('#time-zone-help', HTMLElement), 'timeZoneHelp'],
  [saveTimeZoneButton, 'saveTimeZone'],
  [required('#disconnect-help', HTMLElement), 'disconnectHelp'],
  [disconnectButton, 'disconnect'],
];
for (const [element, key] of STATIC_TEXT) {
  element.textContent = translate(key);
}
required('#calendar-guide', HTMLElement).setAttribute('aria-label', translate('calendarGuide'));

openAdp.addEventListener('click', () => {
  void browser.tabs.create({ url: 'https://workforcenow.adp.com/' });
});

openSchedule.addEventListener('click', () => {
  void browser.tabs.create({ url: ADP_MY_SCHEDULE_URL });
});

connectGoogle.addEventListener('click', () => {
  connectGoogle.disabled = true;
  googleStatus.textContent = '';
  void browser.runtime
    .sendMessage({ type: CONNECT_GOOGLE_MESSAGE })
    .then((result: unknown) => {
      if (isConnected(result)) {
        googleStatus.textContent = '';
        return;
      }
      googleStatus.textContent = connectFailureText(result);
    })
    .catch(() => {
      googleStatus.textContent = translate('connectGoogleFailed');
    })
    .finally(() => {
      connectGoogle.disabled = false;
      void refresh();
    });
});

googleSignOut.addEventListener('click', () => {
  googleSignOut.disabled = true;
  void browser.runtime.sendMessage({ type: SIGN_OUT_GOOGLE_MESSAGE })
    .then((result: { ok: boolean }) => {
      googleStatus.textContent = translate(result.ok ? 'googleSignedOut' : 'googleSignOutFailed');
    })
    .catch(() => { googleStatus.textContent = translate('googleSignOutFailed'); })
    .finally(() => { googleSignOut.disabled = false; void refresh(); });
});

firstSync.addEventListener('click', () => {
  firstSync.disabled = true;
  syncStatus.textContent = translate('syncing');
  void openSyncPopup(browser.action)
    .then(() => { syncStatus.textContent = ''; })
    .catch(() => { syncStatus.textContent = syncStatusText(failed(), translate); })
    .finally(() => { firstSync.disabled = false; void refresh(); });
});

const zones = new Set([browserZone(), ...Intl.supportedValuesOf('timeZone')]);
const zoneOptions = document.createDocumentFragment();
for (const zone of [...zones].sort()) {
  zoneOptions.append(new Option(zone.replaceAll('_', ' '), zone));
}
timeZoneInput.append(zoneOptions);

useBrowserTimeZone.addEventListener('click', () => {
  void saveTimeZone(storage, '').then(() => {
    timeZoneDirty = false;
    timeZoneStatus.textContent = translate('timeZoneSaved');
    return refresh();
  });
});

timeZoneInput.addEventListener('change', () => {
  timeZoneDirty = true;
});

saveTimeZoneButton.addEventListener('click', () => {
  void saveTimeZone(storage, timeZoneInput.value).then((outcome) => {
    timeZoneStatus.textContent = translate(outcome === 'saved' ? 'timeZoneSaved' : 'timeZoneInvalid');
    if (outcome === 'saved') {
      timeZoneDirty = false;
    }
    return refresh();
  });
});

disconnectButton.addEventListener('click', () => {
  if (!window.confirm(translate('disconnectConfirm'))) {
    return;
  }
  disconnectButton.disabled = true;
  void disconnectExtension({
    async loadToken() {
      return (await createTokenStore(storage).load())?.accessToken ?? null;
    },
    revoke(token) {
      return revokeGoogleAccessToken(fetch, token);
    },
    clearAll() {
      return browser.storage.local.clear();
    },
  })
    .then((outcome) => {
      timeZoneDirty = false;
      timeZoneInput.value = '';
      disconnectStatus.textContent = translate(outcome === 'forgotten' ? 'disconnectFailed' : 'disconnected');
    })
    .catch(() => {
      disconnectStatus.textContent = translate('disconnectFailed');
    })
    .finally(() => {
      disconnectButton.disabled = false;
      void refresh();
    });
});

browser.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') {
    return;
  }
  if (Object.keys(changes).some((key) => onboardingKeys.has(key))) {
    void refresh();
  }
});

void refresh();

async function refresh(): Promise<void> {
  const progress = await readOnboardingProgress(storage, browserZone());
  render(onboardingStep(progress), progress);
}

function render(step: OnboardingStep, progress: OnboardingProgress): void {
  const googleConfirmed = progress.googleConnected && progress.googleEmail !== '';
  const complete: Record<string, boolean> = {
    'adp-signed-in': progress.positionCaptured,
    'my-schedule': progress.positionCaptured,
    google: googleConfirmed,
    'first-sync': progress.firstSyncDone,
  };
  for (const item of stepItems) {
    const current = item.dataset.step === step;
    item.classList.toggle('current', current);
    item.classList.toggle('complete', complete[item.dataset.step ?? ''] === true);
    if (current) {
      item.setAttribute('aria-current', 'step');
    } else {
      item.removeAttribute('aria-current');
    }
  }
  openAdp.hidden = progress.positionCaptured;
  adpConfirmed.hidden = !progress.positionCaptured;
  openSchedule.hidden = progress.positionCaptured;
  positionCaptured.hidden = !progress.positionCaptured;
  googleConnected.hidden = !progress.googleConnected;
  googleConnected.textContent = progress.googleEmail ? translate('googleConnected', progress.googleEmail) : translate('googleReconnect');
  googleSignOut.hidden = !progress.googleConnected;
  connectGoogle.hidden = progress.googleConnected && progress.googleEmail !== '';
  firstSync.hidden = !progress.positionCaptured || !progress.googleConnected || progress.googleEmail === '';
  syncDone.hidden = !progress.firstSyncDone;
  done.hidden = step !== 'done';
  if (!timeZoneDirty) {
    if (!zones.has(progress.syncTimeZone)) {
      zones.add(progress.syncTimeZone);
      timeZoneInput.add(new Option(progress.syncTimeZone.replaceAll('_', ' '), progress.syncTimeZone));
    }
    timeZoneInput.value = progress.syncTimeZone;
  }
}

function connectFailureText(result: unknown): string {
  if (isPopupSyncResult(result) && !result.ok && result.reason === 'missing-client') {
    return syncStatusText(result, translate);
  }
  return translate('connectGoogleFailed');
}

function isConnected(value: unknown): boolean {
  return typeof value === 'object' && value !== null && (value as { ok?: unknown }).ok === true && 'accessToken' in value;
}

function failed() {
  return { ok: false as const, reason: 'sync-failed' as const };
}

function required<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`Onboarding page is missing ${selector}`);
  }
  return element;
}
