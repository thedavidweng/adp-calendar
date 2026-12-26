import { syncRequestFor } from './sync-trigger.ts';

export const ONBOARDING_PAGE = '/onboarding.html';
export const SIGN_OUT_GOOGLE_MESSAGE = 'sign-out-google';
export const CONNECT_GOOGLE_MESSAGE = 'connect-google';

export type OnboardingStep = 'adp-signed-in' | 'google' | 'first-sync' | 'done';

export interface OnboardingFlags {
  positionCaptured: boolean;
  googleConnected: boolean;
  firstSyncDone: boolean;
}

export function onboardingStep(flags: OnboardingFlags): OnboardingStep {
  if (!flags.positionCaptured) {
    return 'adp-signed-in';
  }
  if (!flags.googleConnected) {
    return 'google';
  }
  if (!flags.firstSyncDone) {
    return 'first-sync';
  }
  return 'done';
}

export type ExtensionCommand = { type: 'connect-google' } | { type: 'sign-out-google' } | { type: 'sync'; forced: boolean };

function messageType(message: unknown): unknown {
  if (typeof message !== 'object' || message === null) {
    return undefined;
  }
  return (message as { type?: unknown }).type;
}

export function extensionCommand(message: unknown): ExtensionCommand | null {
  const type = messageType(message);
  if (type === CONNECT_GOOGLE_MESSAGE) {
    return { type: 'connect-google' };
  }
  if (type === SIGN_OUT_GOOGLE_MESSAGE) {
    return { type: 'sign-out-google' };
  }
  const sync = syncRequestFor({ message });
  if (!sync) {
    return null;
  }
  return { type: 'sync', forced: sync.forced };
}

export const ONBOARDING_MESSAGE_KEYS = [
  'onboardingTitle',
  'adpSignedInTitle',
  'adpSignedInBody',
  'openAdpSignIn',
  'adpAccessConfirmed',
  'calendarGuide',
  'calendarGuideCaption',
  'calendarNav',
  'thingsToDoNav',
  'googleSignOut',
  'googleSignedOut',
  'googleSignOutFailed',
  'googleReconnect',
  'useBrowserTimeZone',
  'myScheduleTitle',
  'myScheduleBody',
  'openWorkforceNow',
  'positionCaptured',
  'connectGoogleTitle',
  'connectGoogleBody',
  'connectGoogle',
  'connectGoogleFailed',
  'googleConnected',
  'firstSyncTitle',
  'firstSyncBody',
  'runFirstSync',
  'firstSyncDone',
  'onboardingDone',
  'settingsTitle',
  'timeZoneLabel',
  'timeZoneHelp',
  'saveTimeZone',
  'timeZoneSaved',
  'timeZoneInvalid',
  'disconnect',
  'disconnectHelp',
  'disconnectConfirm',
  'disconnected',
  'disconnectFailed',
  'settings',
] as const;

export type OnboardingMessageKey = (typeof ONBOARDING_MESSAGE_KEYS)[number];
