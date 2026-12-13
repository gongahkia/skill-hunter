import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ChromeMessage, ChromeMessageResponse } from '@/types';
import { ENABLED_KEY } from '@/utils/constants';

jest.mock('../card', () => ({
  HoverCard: jest
    .fn()
    .mockImplementation(() => ({ destroy: jest.fn(), refresh: jest.fn(), setScanning: jest.fn() })),
}));
let change: (changes: Record<string, { newValue: unknown }>, area: string) => void;
let message: (
  msg: ChromeMessage,
  sender: unknown,
  respond: (response: ChromeMessageResponse) => void
) => void;
async function start(): Promise<void> {
  document.documentElement.innerHTML = readFileSync(
    resolve(__dirname, '../../../tests/fixtures/legislation.html'),
    'utf8'
  );
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        onMessage: {
          addListener: (fn: typeof message) => {
            message = fn;
          },
        },
      },
      storage: {
        local: { get: jest.fn().mockResolvedValue({}) },
        onChanged: {
          addListener: (fn: typeof change) => {
            change = fn;
          },
        },
      },
    },
  });
  await import('../../content');
  await Promise.resolve();
}
afterEach(() => {
  change?.({ [ENABLED_KEY]: { newValue: false } }, 'local');
  Reflect.deleteProperty(globalThis, 'chrome');
  jest.restoreAllMocks();
  jest.useRealTimers();
  jest.resetModules();
});
it('starts disabled, responds with metadata and applies the global toggle without touching the title or scrolling', async () => {
  await start();
  const title = document.title;
  const overflow = document.documentElement.style.overflow;
  const root = document.getElementById('legisContent') as HTMLElement;
  const original = root.textContent;
  const respond = jest.fn<void, [ChromeMessageResponse]>();
  message({ action: 'get_page_summary' }, {}, respond);
  const response = respond.mock.calls[0]?.[0];
  expect(response.enabled).toBe(false);
  expect(response.pageSummary?.title).toBe('Synthetic Test Act 2026');
  expect(root.querySelector('[data-skill-hunter-reference]')).toBeNull();
  change({ [ENABLED_KEY]: { newValue: true } }, 'local');
  expect(root.querySelector('[data-skill-hunter-reference]')).not.toBeNull();
  expect(document.title).toBe(title);
  expect(document.documentElement.style.overflow).toBe(overflow);
  expect(root.textContent).toBe(original);
  change({ [ENABLED_KEY]: { newValue: false } }, 'local');
  expect(root.querySelector('[data-skill-hunter-reference]')).toBeNull();
  expect(root.textContent).toBe(original);
});
it('handles document-root replacement after enabling', async () => {
  await start();
  change({ [ENABLED_KEY]: { newValue: true } }, 'local');
  const replacement = document.createElement('div');
  replacement.id = 'legisContent';
  replacement.innerHTML = '<p>SGCA and SLR</p>';
  document.getElementById('legisContent')?.replaceWith(replacement);
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(replacement.querySelectorAll('[data-skill-hunter-reference]')).toHaveLength(2);
  change({ [ENABLED_KEY]: { newValue: false } }, 'local');
  expect(replacement.textContent).toBe('SGCA and SLR');
});

it('ignores unrelated updates, coalesces document edits and refreshes existing definitions', async () => {
  const { Annotations } = await import('../annotations');
  const scan = jest.spyOn(Annotations.prototype, 'scan');
  await start();
  change({ [ENABLED_KEY]: { newValue: true } }, 'local');
  expect(scan).toHaveBeenCalledTimes(1);
  const unrelated = document.createElement('div');
  document.body.append(unrelated);
  unrelated.className = 'unrelated';
  await new Promise((resolve) => setTimeout(resolve, 180));
  expect(scan).toHaveBeenCalledTimes(1);
  const term = document.querySelector('#pr3-ss1- [data-skill-hunter-reference]') as HTMLElement;
  const def = document.querySelector('.def') as HTMLElement;
  def.textContent = '“subscriber” means an updated definition;';
  const use = document.createElement('p');
  use.textContent = 'A subscriber.';
  document.getElementById('legisContent')?.append(use);
  await new Promise((resolve) => setTimeout(resolve, 180));
  expect(scan).toHaveBeenCalledTimes(2);
  expect(term.isConnected).toBe(false);
  expect(use.querySelector('[data-skill-hunter-reference]')?.textContent).toBe('subscriber');
});

async function startLongPage() {
  jest.useFakeTimers();
  await start();
  const root = document.getElementById('legisContent') as HTMLElement;
  const original = '<p>Read SGCA.</p>'.repeat(220);
  root.innerHTML = original;
  let clock = 0;
  jest.spyOn(performance, 'now').mockImplementation(() => (clock += 20));
  change({ [ENABLED_KEY]: { newValue: true } }, 'local');
  for (let i = 0; i < 10 && !root.querySelector('[data-skill-hunter-reference]'); i++)
    jest.advanceTimersToNextTimer();
  const count = root.querySelectorAll('[data-skill-hunter-reference]').length;
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(220);
  return { root, original };
}

it('restores a partially annotated page immediately and cancels queued work on disable', async () => {
  const { root, original } = await startLongPage();
  change({ [ENABLED_KEY]: { newValue: false } }, 'local');
  expect(root.innerHTML).toBe(original);
  jest.runAllTimers();
  expect(root.innerHTML).toBe(original);
  change({ [ENABLED_KEY]: { newValue: true } }, 'local');
  jest.runAllTimers();
  expect(root.querySelectorAll('[data-skill-hunter-reference]')).toHaveLength(220);
});

it('restarts interrupted scans with the latest anchors and no duplicate wrappers', async () => {
  const { root } = await startLongPage();
  const first = root.querySelector('p') as HTMLElement;
  first.textContent = 'Read section 24.';
  root.insertAdjacentHTML('beforeend', '<div id="pr24-he-">New section</div>');
  await Promise.resolve();
  jest.runAllTimers();
  expect(first.querySelector('span')?.textContent).toBe('section 24');
  expect(root.querySelectorAll('[data-skill-hunter-reference]')).toHaveLength(220);
  expect(root.querySelector('span span')).toBeNull();
});

it('discards a partial index when the page changes before the first annotation', async () => {
  jest.useFakeTimers();
  await start();
  const root = document.getElementById('legisContent') as HTMLElement;
  root.innerHTML =
    '<p>See section 1 and section 2.</p><div id="pr1-he-">Heading</div>' +
    Array.from({ length: 600 }, (_, i) => `<a name="target-${i}"></a>`).join('');
  let clock = 0;
  jest.spyOn(performance, 'now').mockImplementation(() => (clock += 30));
  change({ [ENABLED_KEY]: { newValue: true } }, 'local');
  expect(root.querySelector('span')).toBeNull();
  (root.querySelector('div') as HTMLElement).id = 'pr2-he-';
  await Promise.resolve();
  jest.runAllTimers();
  expect(root.querySelectorAll('p span')).toHaveLength(1);
  expect(root.querySelector('p span')?.textContent).toBe('section 2');
});

it('abandons the old iterator and restores the detached source on mid-scan replacement', async () => {
  const { root, original } = await startLongPage();
  const next = root.cloneNode(false) as HTMLElement;
  next.innerHTML = '<p>SGHC(A)</p>';
  root.replaceWith(next);
  await Promise.resolve();
  jest.runAllTimers();
  expect(root.innerHTML).toBe(original);
  expect(next.querySelector('[data-skill-hunter-reference]')?.textContent).toBe('SGHC(A)');
});

it('coalesces streamed SSO tables and still annotates a stalled partial document', async () => {
  jest.useFakeTimers();
  const { Annotations } = await import('../annotations');
  const scan = jest.spyOn(Annotations.prototype, 'scan');
  await start();
  const root = document.getElementById('legisContent') as HTMLElement;
  root.innerHTML = '<p>Read section 22.</p>';
  change({ [ENABLED_KEY]: { newValue: true } }, 'local');
  const loader = document.createElement('div');
  loader.className = 'ajax-loading';
  root.append(loader);
  for (let i = 0; i < 6; i++) {
    loader.insertAdjacentHTML('beforebegin', '<table><tr><td>SGCA</td></tr></table>');
    await Promise.resolve();
    jest.advanceTimersByTime(220);
  }
  expect(scan).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(800);
  expect(scan).toHaveBeenCalledTimes(2);
  expect(root.querySelectorAll('td span')).toHaveLength(6);
  loader.outerHTML = '<div id="pr22-he-">Late section</div>';
  await Promise.resolve();
  jest.advanceTimersByTime(150);
  expect(scan).toHaveBeenCalledTimes(3);
  expect(root.querySelector('p span')?.textContent).toBe('section 22');
});
