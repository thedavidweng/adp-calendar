import type { LastSuccess, SyncResult } from '@adp-calendar/core';
import { SIGN_IN_NOTIFICATION_ID } from './reauth.ts';

export type PopupSyncResult = SyncResult | { ok: false; reason: 'missing-client' | 'sync-failed' };

export const REPORT_ISSUE_URL = 'https://github.com/thedavidweng/adp-calendar/issues/new';

export type NoticeClick = 'remember-sign-in' | 'open-workforce' | 'report-issue';

export interface SyncNotice {
  id: string;
  messageKey: MessageKey;
  click: NoticeClick | null;
}

const NOTICES: readonly (SyncNotice & { reason: string })[] = [
  { reason: 'needs-sign-in', id: SIGN_IN_NOTIFICATION_ID, messageKey: 'needsSignIn', click: 'remember-sign-in' },
  { reason: 'position-invalid', id: 'adp-position-invalid', messageKey: 'positionInvalid', click: 'open-workforce' },
  { reason: 'shape-drift', id: 'adp-shape-drift', messageKey: 'shapeDrift', click: 'report-issue' },
  { reason: 'google-auth', id: 'adp-google-auth', messageKey: 'googleAuth', click: null },
];

const NOTICE_BY_REASON = new Map(NOTICES.map(({ reason, ...notice }) => [reason, notice]));
const NOTICE_BY_ID = new Map(NOTICES.map(({ reason: _reason, ...notice }) => [notice.id, notice]));

export type MessageKey =
  | 'syncCreatedSummary'
  | 'syncSummary'
  | 'noPosition'
  | 'needsSignIn'
  | 'sessionDead'
  | 'noSchedule'
  | 'positionInvalid'
  | 'shapeDrift'
  | 'adpError'
  | 'adpErrorNoDetail'
  | 'googleAuth'
  | 'calendarMissing'
  | 'conflict'
  | 'googleError'
  | 'missingClient'
  | 'syncFailed'
  | 'reportIssue'
  | 'syncing'
  | 'syncNow'
  | 'notDue'
  | 'lastSync'
  | 'noLastSync'
  | 'settings';

const FAILURE_MESSAGE_KEY = new Map<string, MessageKey>([
  ['no-position', 'noPosition'],
  ['needs-sign-in', 'needsSignIn'],
  ['session-dead', 'sessionDead'],
  ['no-schedule', 'noSchedule'],
  ['position-invalid', 'positionInvalid'],
  ['shape-drift', 'shapeDrift'],
  ['adp-error', 'adpError'],
  ['google-auth', 'googleAuth'],
  ['calendar-missing', 'calendarMissing'],
  ['conflict', 'conflict'],
  ['google-error', 'googleError'],
  ['missing-client', 'missingClient'],
  ['sync-failed', 'syncFailed'],
]);

type Translator = (key: MessageKey, substitution?: string | string[]) => string;

export function showsReportIssue(result: PopupSyncResult): boolean {
  return !result.ok && result.reason === 'shape-drift';
}

export function noticeForSyncResult(result: { ok: boolean; reason?: string }): SyncNotice | null {
  if (result.ok || !result.reason) {
    return null;
  }
  return NOTICE_BY_REASON.get(result.reason) ?? null;
}

export function noticeForClick(notificationId: string): SyncNotice | null {
  return NOTICE_BY_ID.get(notificationId) ?? null;
}

export function isPopupSyncResult(value: unknown): value is PopupSyncResult {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.ok === true) {
    return (
      typeof record.calendarId === 'string' &&
      typeof record.createdCalendar === 'boolean' &&
      typeof record.created === 'number' &&
      typeof record.updated === 'number' &&
      typeof record.restored === 'number' &&
      typeof record.deleted === 'number'
    );
  }
  if (record.ok !== false || typeof record.reason !== 'string') {
    return false;
  }
  if (record.reason === 'adp-error') {
    return typeof record.description === 'string';
  }
  return FAILURE_MESSAGE_KEY.has(record.reason);
}

export function lastSuccessText(
  last: LastSuccess | null,
  translate: Translator,
  formatWhen: (at: string) => string,
): string {
  if (!last) {
    return translate('noLastSync');
  }
  return translate('lastSync', [
    formatWhen(last.at),
    String(last.summary.created),
    String(last.summary.updated),
    String(last.summary.restored),
    String(last.summary.deleted),
  ]);
}

export function syncStatusText(result: PopupSyncResult, translate: Translator): string {
  if (result.ok) {
    if (!('created' in result)) {
      return translate('notDue');
    }
    const counts = [String(result.created), String(result.updated), String(result.restored), String(result.deleted)];
    return translate(result.createdCalendar ? 'syncCreatedSummary' : 'syncSummary', counts);
  }
  if (result.reason === 'adp-error') {
    return result.description ? translate('adpError', result.description) : translate('adpErrorNoDetail');
  }
  return translate(FAILURE_MESSAGE_KEY.get(result.reason) ?? 'syncFailed');
}
