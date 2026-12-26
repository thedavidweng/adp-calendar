import { createPageAdpSource as createCorePageAdpSource } from '@adp-calendar/core/adp-source';
import { browser } from 'wxt/browser';
import type { KeyValueStorage } from '../storage.ts';

export function extensionStorage(): KeyValueStorage {
  return {
    async get(keys) {
      return (await browser.storage.local.get([...keys])) as Record<string, unknown>;
    },
    async set(items) {
      await browser.storage.local.set(items);
    },
  };
}

export function createPageAdpSource() {
  return createCorePageAdpSource(async (url) => {
    const response = await fetch(url, { credentials: 'include' });
    return { redirected: response.redirected, url: response.url, text: await response.text() };
  });
}
