export type MonthlyViewEnvelope =
  | { ok: true; data: Record<string, unknown>; details: unknown[] }
  | { ok: false; reason: 'no-schedule' }
  | { ok: false; reason: 'position-invalid' }
  | { ok: false; reason: 'shape-drift' }
  | { ok: false; reason: 'adp-error'; description: string };

export function unwrapMonthlyViewDetails(body: unknown): MonthlyViewEnvelope {
  if (!isRecord(body) || !isRecord(body.data)) {
    return { ok: false, reason: 'shape-drift' };
  }
  const data = body.data;
  const statusDescription = data.statusDescription;
  // err_nonTimeEmployee also names field positionId; that is an empty schedule, not an invalid Position.
  if (statusDescription === 'err_nonTimeEmployee') {
    return { ok: false, reason: 'no-schedule' };
  }
  if (data.status === 'failure' || data.statusCode !== 200) {
    if (failureMentionsPosition(data)) {
      return { ok: false, reason: 'position-invalid' };
    }
    const description = typeof statusDescription === 'string' ? statusDescription : '';
    return { ok: false, reason: 'adp-error', description };
  }
  if (!Array.isArray(data.details)) {
    return { ok: false, reason: 'shape-drift' };
  }
  return { ok: true, data, details: data.details };
}

export function failureMentionsPosition(data: Record<string, unknown>): boolean {
  if (typeof data.statusDescription === 'string' && data.statusDescription.includes('positionId')) {
    return true;
  }
  if (!Array.isArray(data.details)) {
    return false;
  }
  for (const detail of data.details) {
    if (!isRecord(detail)) {
      continue;
    }
    if (typeof detail.err_msg === 'string' && detail.err_msg.includes('positionId')) {
      return true;
    }
    if (!Array.isArray(detail.messages)) {
      continue;
    }
    for (const message of detail.messages) {
      if (typeof message === 'string' && message.includes('positionId')) {
        return true;
      }
      if (!isRecord(message)) {
        continue;
      }
      if (message.field === 'positionId') {
        return true;
      }
      if (typeof message.message === 'string' && message.message.includes('positionId')) {
        return true;
      }
    }
  }
  return false;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
