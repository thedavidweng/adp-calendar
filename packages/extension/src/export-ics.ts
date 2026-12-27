import type { AdpSource, ExportResult, StateStore } from '@adp-calendar/core';
import { exportSchedule } from '@adp-calendar/core/export';
import { TIME_ZONE_KEY } from './settings.ts';
import { createSnapshotStorage, POSITION_KEY, type KeyValueStorage } from './storage.ts';

export type PopupExportResult = ExportResult | { ok: false; reason: 'export-failed' };

export type ExportMessageKey =
  | 'exportIcs'
  | 'exporting'
  | 'exportDone'
  | 'exportSessionDead'
  | 'exportFailed'
  | 'noPosition'
  | 'noSchedule'
  | 'positionInvalid'
  | 'shapeDrift'
  | 'adpError'
  | 'adpErrorNoDetail';

type Translator = (key: ExportMessageKey, substitution?: string | string[]) => string;

const EXPORT_FAILURE_KEY = new Map<string, ExportMessageKey>([
  ['no-position', 'noPosition'],
  ['session-dead', 'exportSessionDead'],
  ['no-schedule', 'noSchedule'],
  ['position-invalid', 'positionInvalid'],
  ['shape-drift', 'shapeDrift'],
  ['adp-error', 'adpError'],
  ['export-failed', 'exportFailed'],
]);

export async function createExportSnapshotStorage(storage: KeyValueStorage): Promise<KeyValueStorage> {
  const items = await storage.get([POSITION_KEY, TIME_ZONE_KEY]);
  const initial: Record<string, unknown> = {};
  for (const key of [POSITION_KEY, TIME_ZONE_KEY] as const) {
    initial[key] = key in items ? items[key] : null;
  }
  return createSnapshotStorage(storage, initial);
}

/** Export reads ADP only. It works without Google and never touches the Shift Calendar. */
export async function runExtensionExport(deps: {
  adp: AdpSource;
  state: StateStore;
  now: () => Date;
  timeZone: () => Promise<string>;
}): Promise<PopupExportResult> {
  try {
    return await exportSchedule({
      adp: deps.adp,
      clock: { now: deps.now },
      state: deps.state,
      timeZone: await deps.timeZone(),
    });
  } catch {
    return { ok: false, reason: 'export-failed' };
  }
}

export function exportStatusText(result: PopupExportResult, translate: Translator): string {
  if (result.ok) {
    return translate('exportDone', [result.filename, String(result.shiftCount)]);
  }
  if (result.reason === 'adp-error') {
    return result.description ? translate('adpError', result.description) : translate('adpErrorNoDetail');
  }
  return translate(EXPORT_FAILURE_KEY.get(result.reason) ?? 'exportFailed');
}

export function exportShowsReportIssue(result: PopupExportResult): boolean {
  return !result.ok && result.reason === 'shape-drift';
}
