import type { AdpSource } from './ports.ts';

const MONTHLY_VIEW = 'https://workforcenow.adp.com/mascsr/wfntlm/schedule/v1/monthlyview';
const SAFE_QUERY_VALUE = /^[A-Za-z0-9*._-]*$/;

export interface PageResponse {
  redirected: boolean;
  url: string;
  text: string;
}

export function buildMonthlyViewUrl(
  positionId: string,
  startDate: string,
  endDate: string,
  nowMs: number,
): string {
  return (
    MONTHLY_VIEW +
    '?positionid=' + queryValue(positionId) +
    '&startdate=' + queryValue(startDate) +
    '&enddate=' + queryValue(endDate) +
    '&pfId=&preventCache=' + (Number.isFinite(nowMs) ? String(nowMs) : queryValue(String(nowMs)))
  );
}

export function createPageAdpSource(
  pageFetch: (url: string) => Promise<PageResponse>,
  now: () => number = Date.now,
): AdpSource {
  return {
    async fetchMonthlyView(positionId, startDate, endDate) {
      const response = await pageFetch(buildMonthlyViewUrl(positionId, startDate, endDate, now()));
      if (response.redirected || !isWorkforceNow(response.url)) {
        return { kind: 'redirected' };
      }
      try {
        return { kind: 'json', body: JSON.parse(response.text) as unknown };
      } catch {
        return { kind: 'non-json' };
      }
    },
  };
}

function queryValue(value: string): string {
  if (SAFE_QUERY_VALUE.test(value)) {
    return value;
  }
  try {
    return encodeURIComponent(value)
      .replace(/[!'()~]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
      .replaceAll('%20', '+');
  } catch {
    const params = new URLSearchParams();
    params.set('x', value);
    return params.toString().slice(2);
  }
}

function isWorkforceNow(url: string): boolean {
  if (url.startsWith('https://workforcenow.adp.com/')) {
    return true;
  }
  try {
    return new URL(url).host === 'workforcenow.adp.com';
  } catch {
    return false;
  }
}
