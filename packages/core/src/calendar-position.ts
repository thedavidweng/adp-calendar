import type { StateStore } from './ports.ts';

const POSITION_PATH = '/mascsr/timeoffrequest/ess/metaservices/emppositions/getemployeepositions/';
const POSITION_URL_PREFIX = `https://workforcenow.adp.com${POSITION_PATH}`;

export function calendarPositionRequest(resourceUrl: string): boolean {
  if (!resourceUrl.includes(POSITION_PATH)) {
    return false;
  }
  if (resourceUrl.startsWith(POSITION_URL_PREFIX) && resourceUrl.charCodeAt(POSITION_URL_PREFIX.length) === 63) {
    const plain = plainPfid(resourceUrl, POSITION_URL_PREFIX.length + 1);
    if (plain !== null) {
      return plain;
    }
  }
  try {
    const url = new URL(resourceUrl);
    return url.origin === 'https://workforcenow.adp.com' && url.pathname === POSITION_PATH && !!url.searchParams.get('pfid');
  } catch {
    return false;
  }
}

function plainPfid(url: string, start: number): boolean | null {
  let index = start;
  while (index < url.length) {
    let end = index;
    let encoded = false;
    while (end < url.length) {
      const code = url.charCodeAt(end);
      if (code === 38 || code === 35) {
        break;
      }
      if (code === 37) {
        encoded = true;
      }
      if (code <= 0x20 && (code === 9 || code === 10 || code === 13 || end === url.length - 1)) {
        return null;
      }
      end += 1;
    }
    if (encoded) {
      return null;
    }
    if (url.startsWith('pfid', index) && (end === index + 4 || url.charCodeAt(index + 4) === 61)) {
      return end > index + 5;
    }
    if (end >= url.length || url.charCodeAt(end) === 35) {
      break;
    }
    index = end + 1;
  }
  return false;
}

/** Calendar's own request identifies the selected Position, including when the employee switches jobs. */
export async function captureCalendarPosition(
  resourceUrl: string,
  state: StateStore,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  const pfid = new URL(resourceUrl).searchParams.get('pfid');
  const response = await fetchImpl(resourceUrl, { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`ADP Calendar Position lookup failed: ${response.status}`);
  const body = await response.json() as {
    employeePositinDto: { positionList: Array<{ pFid: string; positionId: string }> };
  };
  const position = body.employeePositinDto.positionList.find((item) => item.pFid === pfid);
  if (!position) return null;
  if (await state.getPositionId() !== position.positionId) await state.setPositionId(position.positionId);
  return position.positionId;
}
