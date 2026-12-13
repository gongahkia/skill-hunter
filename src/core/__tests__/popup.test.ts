import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ENABLED_KEY } from '@/utils/constants';
import type { ChromeMessage, ChromeMessageResponse, PageSummary } from '@/types';

const popup = readFileSync(resolve(__dirname, '../../popup.html'), 'utf8');
const summary: PageSummary = {
  site: 'sso',
  title: 'Example Act',
  type: 'Act',
  status: 'Current',
  court: '',
  citation: '',
  date: '1 January 2020',
  revisedTitle: '2020 Revised Edition',
  hasPdf: true,
  sourceUrl: 'https://sso.agc.gov.sg/Act/Example?WholeDoc=1&RevDate=20211231',
};
const eligibility = { status: 'success', supportedPage: true } as const;
const query = jest.fn<Promise<{ id: number }[]>, []>();
const send = jest.fn<Promise<ChromeMessageResponse | undefined>, [number, ChromeMessage]>();
const get = jest.fn<Promise<Record<string, boolean>>, [string]>();
const set = jest.fn<Promise<void>, [Record<string, boolean>]>();
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
let button: HTMLButtonElement;
async function openPopup() {
  await import('../../popup');
  await settle();
}
beforeEach(() => {
  document.documentElement.innerHTML = popup;
  button = document.getElementById('toggleButton') as HTMLButtonElement;
  query.mockResolvedValue([{ id: 1 }]);
  send.mockImplementation((_id, { action }) =>
    Promise.resolve(
      action === 'check_supported_page' ? eligibility : { status: 'success', pageSummary: summary }
    )
  );
  get.mockResolvedValue({});
  set.mockResolvedValue(undefined);
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { tabs: { query, sendMessage: send }, storage: { local: { get, set } } },
  });
});
afterEach(() => {
  Reflect.deleteProperty(globalThis, 'chrome');
  jest.resetModules();
  jest.resetAllMocks();
});
it('uses a single tab for eligibility and metadata, and prevents double writes', async () => {
  query.mockResolvedValueOnce([{ id: 17 }]);
  await openPopup();
  expect(query).toHaveBeenCalledTimes(1);
  expect(send.mock.calls.map(([id]) => id)).toEqual([17, 17]);
  expect(document.getElementById('statuteTitle')?.textContent).toBe('Example Act');
  expect(document.querySelector('a')?.getAttribute('href')).toBe(summary.sourceUrl);
  expect(button.textContent).toBe('Enable inline previews');
  button.click();
  button.click();
  await settle();
  expect(set).toHaveBeenCalledTimes(1);
  expect(set).toHaveBeenCalledWith({ [ENABLED_KEY]: true });
  expect(button.textContent).toBe('Disable inline previews');
});
it('shows the citation and court and disables an existing setting', async () => {
  send.mockResolvedValueOnce(eligibility).mockResolvedValueOnce({
    status: 'success',
    pageSummary: {
      ...summary,
      site: 'elit',
      title: 'A v B',
      type: 'Judgment',
      citation: '[2024] SGCA 12',
      court: 'Court of Appeal',
      hasPdf: false,
      sourceUrl: 'https://www.elitigation.sg/gd/s/2024_SGCA_12',
    },
  });
  get.mockResolvedValue({ [ENABLED_KEY]: true });
  await openPopup();
  expect(document.getElementById('propStatus')?.textContent).toBe('[2024] SGCA 12');
  expect(document.getElementById('propRevised')?.textContent).toBe('Court of Appeal');
  button.click();
  await settle();
  expect(set).toHaveBeenCalledWith({ [ENABLED_KEY]: false });
});
it.each(['query', 'eligibility', 'summary', 'storage', 'invalid source', 'save'])(
  'recovers from a failed %s without leaving the popup loading or changing the setting on retry',
  async (failure) => {
    if (failure === 'query') query.mockRejectedValueOnce(new Error('no tab'));
    if (failure === 'eligibility') send.mockResolvedValueOnce(undefined);
    if (failure === 'summary')
      send.mockResolvedValueOnce(eligibility).mockResolvedValueOnce(undefined);
    if (failure === 'storage') get.mockRejectedValueOnce(new Error('read error'));
    if (failure === 'invalid source')
      send.mockResolvedValueOnce(eligibility).mockResolvedValueOnce({
        status: 'success',
        pageSummary: { ...summary, sourceUrl: 'https://example.org/Act/Test' },
      });
    if (failure === 'save') set.mockRejectedValueOnce(new Error('save error'));
    await openPopup();
    if (failure === 'save') {
      button.click();
      await settle();
    }
    expect(button.dataset.state).toBe('error');
    expect(button.disabled).toBe(false);
    expect(button.textContent).toMatch(/retry/i);
    if (failure === 'invalid source') expect(document.querySelector('#propSource a')).toBeNull();
    button.click();
    await settle();
    expect(button.dataset.state).toBe('ready');
    expect(button.textContent).toBe('Enable inline previews');
    expect(set).toHaveBeenCalledTimes(failure === 'save' ? 1 : 0);
  }
);
it.each(['no tab', 'unsupported page', 'missing script'])(
  'keeps the toggle disabled for %s',
  async (reason) => {
    if (reason === 'no tab') query.mockResolvedValue([]);
    if (reason === 'unsupported page')
      send.mockResolvedValue({ status: 'success', supportedPage: false });
    if (reason === 'missing script') send.mockRejectedValue(new Error('No receiver'));
    await openPopup();
    expect(button.dataset.state).toBe('unsupported');
    expect(button.disabled).toBe(true);
    expect(get).not.toHaveBeenCalled();
  }
);
