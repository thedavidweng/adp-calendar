import { readPositionId, type ExportResult, type StateStore } from '@adp-calendar/core';
import { adpErrorMessage, exportedMessage, t } from './i18n.ts';

export type MessageTone = 'info' | 'success' | 'error';

export interface PanelMessage {
  text: string;
  tone: MessageTone;
  link?: { href: string; label: string };
}

export interface PanelView {
  label: string;
  busy: boolean;
  message: PanelMessage | null;
}

export interface ExportPanel {
  render(view: PanelView): void;
}

export interface ShellDom {
  iframeSrcs(): readonly string[];
  mountPanel(view: PanelView, onExport: () => void, onMessageDismiss?: () => void): ExportPanel;
  download(filename: string, body: string): void;
}

export interface ShellStateStore extends StateStore {
  positionRevision?(): number;
}

export interface UserscriptShell {
  rescan(srcs?: readonly string[]): Promise<void>;
  /** Called after the current ADP Calendar revealed a Position, which counts as reopening Calendar. */
  positionObserved(): Promise<void>;
  exportNow(): Promise<void>;
}

function sameLink(left: PanelMessage['link'], right: PanelMessage['link']): boolean {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return left.href === right.href && left.label === right.label;
}

function sameMessage(left: PanelMessage | null, right: PanelMessage | null): boolean {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return left.text === right.text && left.tone === right.tone && sameLink(left.link, right.link);
}

function samePanelView(left: PanelView | null, right: PanelView): boolean {
  return left !== null && left.label === right.label && left.busy === right.busy && sameMessage(left.message, right.message);
}

export function startUserscript(deps: {
  dom: ShellDom;
  state: ShellStateStore;
  runExport: () => Promise<ExportResult>;
}): UserscriptShell {
  let panel: ExportPanel | null = null;
  let busy = false;
  let message: PanelMessage | null = null;
  let rejectedPositionId: string | null = null;
  let sawScheduleLeave = false;
  let lastSavedPositionId: string | null = null;
  let lastPositionRevision: number | undefined;
  let lastRendered: PanelView | null = null;

  function view(): PanelView {
    return { label: busy ? t('exporting') : t('exportButton'), busy, message };
  }

  function statePositionRevision(): number | undefined {
    return deps.state.positionRevision?.();
  }

  function render(): void {
    const next = view();
    if (!panel) {
      panel = deps.dom.mountPanel(
        next,
        () => {
          void exportNow();
        },
        () => {
          if (message) {
            message = null;
            render();
          }
        },
      );
      lastRendered = next;
      return;
    }
    if (samePanelView(lastRendered, next)) {
      return;
    }
    panel.render(next);
    lastRendered = next;
  }

  function show(next: PanelMessage | null): void {
    message = next;
    render();
  }

  async function exportNow(): Promise<void> {
    if (busy) {
      return;
    }
    const attemptedPositionId = await deps.state.getPositionId();
    if (rejectedPositionId || !attemptedPositionId) {
      show({ text: t(rejectedPositionId ? 'openCalendarAgain' : 'openCalendar'), tone: 'info' });
      return;
    }
    busy = true;
    show(null);
    try {
      const result = await deps.runExport();
      busy = false;
      if (result.ok) {
        deps.dom.download(result.filename, result.ics);
        show({ text: exportedMessage(result.filename, result.shiftCount), tone: 'success' });
        return;
      }
      switch (result.reason) {
        case 'session-dead':
          show({ text: t('signIn'), tone: 'error' });
          return;
        case 'no-schedule':
          show({ text: t('noSchedule'), tone: 'info' });
          return;
        case 'position-invalid':
          rejectedPositionId = attemptedPositionId;
          sawScheduleLeave = !readPositionId(deps.dom.iframeSrcs());
          if ((await deps.state.getPositionId()) === attemptedPositionId) {
            await deps.state.clearPositionId();
          }
          lastSavedPositionId = null;
          lastPositionRevision = statePositionRevision();
          show({ text: t('openCalendarAgain'), tone: 'error' });
          return;
        case 'shape-drift':
          show({
            text: t('shapeDrift'),
            tone: 'error',
            link: { href: t('reportIssueUrl'), label: t('reportIssue') },
          });
          return;
        case 'adp-error':
          show({ text: adpErrorMessage(result.description), tone: 'error' });
          return;
        case 'no-position':
          show({ text: t('openCalendar'), tone: 'info' });
          return;
      }
    } catch {
      busy = false;
      show({ text: t('exportFailed'), tone: 'error' });
    }
  }

  async function rescan(srcs?: readonly string[]): Promise<void> {
    const found = readPositionId(srcs ?? deps.dom.iframeSrcs());
    let changed = false;
    if (rejectedPositionId) {
      if (!found) {
        sawScheduleLeave = true;
      } else if (sawScheduleLeave || found !== rejectedPositionId) {
        changed = accept();
        await savePosition(found);
      }
    } else if (found) {
      changed = accept();
      await savePosition(found);
    }
    if (!panel || changed) {
      render();
    }
  }

  async function savePosition(positionId: string): Promise<void> {
    if (lastSavedPositionId === positionId && lastPositionRevision === statePositionRevision()) {
      return;
    }
    if ((await deps.state.getPositionId()) !== positionId) {
      await deps.state.setPositionId(positionId);
    }
    lastSavedPositionId = positionId;
    lastPositionRevision = statePositionRevision();
  }

  /** Returns whether a stale "open Calendar" hint was cleared. */
  function accept(): boolean {
    rejectedPositionId = null;
    sawScheduleLeave = false;
    if (message?.text === t('openCalendar') || message?.text === t('openCalendarAgain')) {
      message = null;
      return true;
    }
    return false;
  }

  return {
    rescan,
    exportNow,
    async positionObserved() {
      if (accept() || !panel) {
        render();
      }
    },
  };
}
