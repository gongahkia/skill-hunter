/**
 * Popup script - Controls the extension popup interface
 */

import type { ChromeMessage, ChromeMessageResponse, PageSummary } from '@/types';
import { ENABLED_KEY } from '@/utils/constants';
import { isSupportedUrl } from '@/utils/network';
import { logger } from '@/utils/logger';

const popupLogger = logger.withContext('popup');

const PROPERTY_FIELDS = [
  'propType',
  'propStatus',
  'propDate',
  'propRevised',
  'propPdf',
  'propSource',
] as const;

type ButtonState = 'loading' | 'ready' | 'unsupported' | 'error';

function setButton(state: ButtonState, label: string): void {
  const btn = document.getElementById('toggleButton');
  if (!(btn instanceof HTMLButtonElement)) return;
  btn.dataset.state = state;
  btn.textContent = label;
  btn.disabled = state === 'loading' || state === 'unsupported';
}

async function sendToTab(
  tabId: number,
  message: ChromeMessage
): Promise<ChromeMessageResponse | undefined> {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // A tab without the extension's content script cannot supply a page summary.
    return { status: 'unsupported_page' };
  }
}

function setTitle(title: string, isEmpty: boolean): void {
  const titleEl = document.getElementById('statuteTitle');
  if (!(titleEl instanceof HTMLElement)) return;
  titleEl.textContent = title;
  titleEl.classList.toggle('popup-title-empty', isEmpty);
}

function setPropertyValue(id: string, value: string, opts?: { href?: string }): void {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLElement)) return;
  el.textContent = '';
  const empty = !value || value === '—';
  el.classList.toggle('popup-property-empty', empty);
  if (empty) {
    el.textContent = '—';
    return;
  }
  if (opts?.href) {
    const link = document.createElement('a');
    link.href = opts.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = value;
    el.appendChild(link);
    return;
  }
  el.textContent = value;
}

function truncateUrl(url: string, maxLen = 48): string {
  if (url.length <= maxLen) return url;
  try {
    const u = new URL(url);
    const truncatedPath = u.pathname.length > 24 ? `${u.pathname.slice(0, 24)}…` : u.pathname;
    return `${u.hostname}${truncatedPath}`;
  } catch {
    return `${url.slice(0, maxLen)}…`;
  }
}

function renderPageSummary(summary: PageSummary): void {
  setTitle(summary.title, false);
  setPropertyValue('propType', summary.type);
  setPropertyValue('propStatus', summary.site === 'elit' ? summary.citation : summary.status);
  const statusLabel = document.getElementById('labelStatus');
  const revisedLabel = document.getElementById('labelRevised');
  if (statusLabel) statusLabel.textContent = summary.site === 'elit' ? 'citation' : 'status';
  if (revisedLabel) revisedLabel.textContent = summary.site === 'elit' ? 'court' : 'revised';
  setPropertyValue('propDate', summary.date);
  setPropertyValue('propRevised', summary.site === 'elit' ? summary.court : summary.revisedTitle);
  setPropertyValue('propPdf', summary.hasPdf ? 'Official PDF available' : 'Not available');
  setPropertyValue('propSource', truncateUrl(summary.sourceUrl), { href: summary.sourceUrl });
}

function renderEmptyProperties(reason: string): void {
  setTitle(reason, true);
  for (const id of PROPERTY_FIELDS) {
    setPropertyValue(id, '');
  }
}

async function checkPageEligibility(): Promise<void> {
  setButton('loading', 'Checking current tab…');

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) {
      renderEmptyProperties('No active tab');
      setButton('unsupported', 'Open SSO or an eLitigation judgment');
      return;
    }
    const eligibility = await sendToTab(tab.id, { action: 'check_supported_page' });
    if (eligibility?.status === 'unsupported_page' || eligibility?.supportedPage === false) {
      renderEmptyProperties('Unsupported page');
      setButton('unsupported', 'Open SSO or an eLitigation judgment');
      return;
    }
    if (eligibility?.status !== 'success' || !eligibility.supportedPage) {
      renderEmptyProperties('Page check unavailable');
      setButton('error', 'Could not check the tab. Retry');
      return;
    }

    const response = await sendToTab(tab.id, { action: 'get_page_summary' });
    const summary = response?.pageSummary;
    if (response?.status !== 'success' || !summary || !isSupportedUrl(summary.sourceUrl)) {
      renderEmptyProperties('Metadata unavailable');
      setButton('error', 'Could not read page details. Retry');
      return;
    }

    renderPageSummary(summary);
    const settings = await chrome.storage.local.get(ENABLED_KEY);
    setButton(
      'ready',
      settings[ENABLED_KEY] === true ? 'Disable inline previews' : 'Enable inline previews'
    );
  } catch {
    setButton('error', 'Could not load preview settings. Retry');
  }
}

function registerGlobalErrorListeners(): void {
  window.addEventListener('error', (event) => {
    popupLogger.error('Unhandled popup runtime error', {
      message: event.message,
      filename: event.filename,
      line: event.lineno,
      column: event.colno,
      error: event.error as unknown,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    popupLogger.error('Unhandled popup promise rejection', { reason: event.reason as unknown });
  });
}

function initialize(): void {
  registerGlobalErrorListeners();

  const toggleButton = document.getElementById('toggleButton');
  if (!(toggleButton instanceof HTMLButtonElement)) {
    popupLogger.error('Toggle button not found in popup');
    return;
  }

  void checkPageEligibility();

  toggleButton.addEventListener('click', () => {
    if (toggleButton.disabled) return;
    if (toggleButton.dataset.state === 'error') {
      void checkPageEligibility();
      return;
    }
    void (async () => {
      setButton('loading', 'Updating…');
      try {
        const settings = await chrome.storage.local.get(ENABLED_KEY);
        const next = settings[ENABLED_KEY] !== true;
        await chrome.storage.local.set({ [ENABLED_KEY]: next });
        setButton('ready', next ? 'Disable inline previews' : 'Enable inline previews');
      } catch {
        setButton('error', 'Could not save preview setting. Retry');
      }
    })();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initialize);
} else {
  initialize();
}
