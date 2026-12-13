import { TextDecoder, TextEncoder } from 'node:util';
import type { FetchResponse } from '@/types';

const url = 'https://sso.agc.gov.sg/Act/Example?WholeDoc=1';
const source = { kind: 'document', url };
const request = { action: 'lookup', lookup: source };
const sender = { id: 'extension', tab: { id: 1 }, url };
const tabs = {
  query: jest.fn().mockResolvedValue([]),
  create: jest.fn().mockResolvedValue({ id: 45 }),
  sendMessage: jest.fn(),
  remove: jest.fn(),
};
const fetchMock = jest.fn();
let listen: (message: unknown, origin: unknown, respond: (value: FetchResponse) => void) => boolean;
function send(message: unknown = request, origin: unknown = sender): Promise<FetchResponse> {
  return new Promise((resolve) => listen(message, origin, resolve));
}
beforeAll(async () => {
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      tabs,
      runtime: {
        id: sender.id,
        onMessage: {
          addListener: (listener: typeof listen) => {
            listen = listener;
          },
        },
      },
    },
  });
  Object.defineProperty(globalThis, 'TextDecoder', { configurable: true, value: TextDecoder });
  globalThis.fetch = fetchMock;
  await import('../../background');
});
afterEach(() => {
  jest.clearAllMocks();
});
afterAll(() => {
  for (const key of ['chrome', 'TextDecoder', 'fetch']) Reflect.deleteProperty(globalThis, key);
});
it('leaves unrelated messages for the content script', () => {
  const reply = jest.fn();
  expect(listen({ action: 'get_page_summary' }, sender, reply)).toBe(false);
  expect(listen(null, sender, reply)).toBe(false);
  expect(reply).not.toHaveBeenCalled();
});
it.each([{ id: 'different' }, { tab: null }, { url: '' }, { url: 'https://example.org/' }])(
  'rejects an ineligible sender %j',
  async (change) => {
    expect((await send(request, { ...sender, ...change })).error).toBe('Unsupported sender');
    expect(fetchMock).not.toHaveBeenCalled();
  }
);
it.each([
  null,
  {},
  'unrecognized',
  { kind: 'other' },
  { kind: 'document', url: 'https://example.org/' },
])('rejects an invalid lookup %j before fetching', async (lookup) => {
  expect((await send({ action: 'lookup', lookup })).ok).toBe(false);
  expect(fetchMock).not.toHaveBeenCalled();
});
it('streams split UTF-8 code points without credentials, redirects or caching', async () => {
  const html = 'café ⚖️';
  const bytes = Array.from(new TextEncoder().encode(html));
  const reader = {
    read: () =>
      Promise.resolve(
        bytes.length
          ? { done: false, value: Uint8Array.of(bytes.shift() as number) }
          : { done: true }
      ),
  };
  fetchMock.mockResolvedValueOnce({
    ok: true,
    headers: { get: (name: string) => (name === 'content-type' ? 'text/html' : null) },
    body: { getReader: () => reader },
  });
  expect(await send()).toEqual({ ok: true, html, url });
  expect(fetchMock).toHaveBeenCalledWith(
    url,
    expect.objectContaining({ credentials: 'omit', redirect: 'error', cache: 'no-store' })
  );
});
it('cancels a response that exceeds the byte limit despite an understated length', async () => {
  const reader = {
    read: jest.fn().mockResolvedValueOnce({ done: false, value: new Uint8Array(8000001) }),
    cancel: jest.fn(),
  };
  fetchMock.mockResolvedValueOnce({
    ok: true,
    headers: { get: (name: string) => (name === 'content-type' ? 'text/html' : '20') },
    body: { getReader: () => reader },
  });
  expect((await send()).error).toContain('too large');
  expect(reader.cancel).toHaveBeenCalledTimes(1);
});
it('limits concurrent requests and drains its queue after failures', async () => {
  const release: Array<() => void> = [];
  fetchMock.mockImplementation(
    () => new Promise((resolve) => release.push(() => resolve({ ok: false, status: 503 })))
  );
  const work = Array.from({ length: 14 }, () => send());
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect((await send()).error).toContain('Too many pending');
  for (const job of work) {
    release.shift()?.();
    expect((await job).error).toContain('503');
    expect(release.length).toBeLessThanOrEqual(2);
  }
  expect(fetchMock).toHaveBeenCalledTimes(14);
});
it('sends a section-specific request and closes only its own source tab', async () => {
  tabs.sendMessage.mockResolvedValueOnce({ ok: true, html: 'requested section', url });
  const result = await send({
    action: 'lookup',
    lookup: { kind: 'rendered', resource: source, section: '4(2)' },
  });
  expect(result.html).toBe('requested section');
  expect(tabs.create).toHaveBeenCalledWith({ url, active: false });
  expect(tabs.sendMessage).toHaveBeenCalledWith(45, {
    action: 'get_source_document',
    section: '4(2)',
  });
  expect(tabs.remove).toHaveBeenCalledWith(45);
});
