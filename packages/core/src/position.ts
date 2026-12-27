const BASE = 'https://workforcenow.adp.com';
const URL_WHITESPACE = /[\t\n\r]/;

export function readPositionId(iframeSrcs: readonly string[]): string | null {
  for (const src of iframeSrcs) {
    const positionId = positionFromSrc(src);
    if (positionId) {
      return positionId;
    }
  }
  return null;
}

function positionFromSrc(src: string): string | null {
  if (!src || (!src.includes('%') && !src.includes('TLM_POSID') && !src.includes('href'))) {
    return null;
  }
  if (!src.includes('href') && !src.includes('%') && !needsUrlNormalization(src)) {
    return clean(plainPositionValue(src));
  }
  let url: URL;
  try {
    url = new URL(src, BASE);
  } catch {
    return null;
  }

  const href = url.searchParams.get('href');
  if (href) {
    try {
      const fromHref = clean(new URL(href, BASE).searchParams.get('TLM_POSID'));
      if (fromHref) {
        return fromHref;
      }
    } catch {
      return null;
    }
  }
  return clean(url.searchParams.get('TLM_POSID'));
}

function needsUrlNormalization(src: string): boolean {
  return src.charCodeAt(0) <= 0x20 || src.charCodeAt(src.length - 1) <= 0x20 || URL_WHITESPACE.test(src);
}

function plainPositionValue(src: string): string | null {
  const queryStart = src.indexOf('?');
  if (queryStart < 0) {
    return null;
  }
  const hashStart = src.indexOf('#');
  if (hashStart >= 0 && hashStart < queryStart) {
    return null;
  }
  const queryEnd = hashStart >= 0 ? hashStart : src.length;
  let index = queryStart + 1;
  while (index < queryEnd) {
    let end = src.indexOf('&', index);
    if (end < 0 || end > queryEnd) {
      end = queryEnd;
    }
    if (src.startsWith('TLM_POSID', index)) {
      if (end === index + 9) {
        return '';
      }
      if (src.charCodeAt(index + 9) === 61) {
        const value = src.slice(index + 10, end);
        return value.includes('+') ? value.replaceAll('+', ' ') : value;
      }
    }
    index = end + 1;
  }
  return null;
}

function clean(value: string | null): string | null {
  return value && value.length > 0 ? value : null;
}
