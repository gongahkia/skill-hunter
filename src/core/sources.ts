import type { PageSummary, Preview } from '@/types';
import { isSupportedUrl } from '@/utils/network';
import { finish, INDEX_BATCH_SIZE } from './batches';

export function sourceText(node: Node, separator: string): string {
  const collect = (current: Node): string => {
    if (current.nodeType === Node.TEXT_NODE) return current.textContent ?? '';
    const block =
      current instanceof Element &&
      current.matches('div,p,br,td,th,tr,li,section,h1,h2,h3,h4,blockquote');
    let text = '';
    for (let child = current.firstChild; child; child = child.nextSibling) text += collect(child);
    return block ? separator + text + separator : text;
  };
  return collect(node).replace(/\s+/g, ' ').trim();
}
export function cleanText(node: Node | null | undefined): string {
  return node ? sourceText(node, ' ') : '';
}
export const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function parseHtml(html: string): Document {
  // A template does not load images/frames or execute fetched scripts.
  const doc = document.implementation.createHTMLDocument('');
  const template = doc.createElement('template');
  template.innerHTML = html;
  template.content
    .querySelectorAll('script,style,iframe,object,embed,link,img')
    .forEach((el) => el.remove());
  doc.body.append(template.content);
  return doc;
}
export function contentRoot(doc: Document): HTMLElement | null {
  return doc.querySelector<HTMLElement>('#legisContent, #divJudgement');
}
export function pageSummary(doc: Document, url: string): PageSummary {
  const elit = new URL(url).hostname === 'www.elitigation.sg';
  const citation =
    cleanText(doc.querySelector('.HN-NeutralCit, .Citation')) || (elit ? doc.title : '');
  const names = Array.from(doc.querySelectorAll('.HN-CaseName, .caseTitle')).map(cleanText);
  const legacyInfo = (label: string): string => {
    const row = Array.from(doc.querySelectorAll('#info-table tr')).find(
      (el) => cleanText(el.querySelector('.txt-label')) === label
    );
    return cleanText(row?.querySelector('.txt-body'));
  };
  return {
    site: elit ? 'elit' : 'sso',
    title: elit
      ? names.find((name) => !/^\[\d{4}\]/.test(name)) || citation
      : cleanText(doc.querySelector('.legis-title, .actHd')) ||
        doc.title.split('|')[0]?.trim() ||
        'Legislation',
    type: elit
      ? 'Judgment'
      : new URL(url).pathname.startsWith('/SL/')
        ? 'Subsidiary legislation'
        : new URL(url).pathname.startsWith('/Bills-Supp/')
          ? 'Supplement'
          : 'Act',
    status: elit ? '' : cleanText(doc.querySelector('.status-value')),
    date: elit
      ? legacyInfo('Decision Date') ||
        cleanText(doc.querySelector('.Judg-Date-Reserved, .Judg-Date')).match(
          /\d{1,2}\s+[A-Za-z]+\s+\d{4}/
        )?.[0] ||
        ''
      : cleanText(doc.querySelector('.cDate')),
    revisedTitle: cleanText(doc.querySelector('.revdHdr')),
    court: elit
      ? doc.querySelector('.HN-Coram')?.childNodes[0]?.textContent?.split('—')[0]?.trim() ||
        legacyInfo('Tribunal/Court')
      : '',
    citation,
    hasPdf: !!doc.querySelector('a[href*="/pdf"], .fa-file-pdf-o'),
    sourceUrl: url,
  };
}
export function sectionNumber(el: Element): string | undefined {
  return /^pr(\d+[A-Z]*)-(?:he-)?$/i.exec(el.id)?.[1];
}
export function isSectionReference(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100 && /^\d+[A-Z]*(?:\(\w+\))*$/i.test(value);
}
export interface Scope {
  part: string;
  section?: string;
  subsection?: string;
}

// Build once per scan. DOM edits invalidate anchors and the source order of scopes.
export function indexSource(root: Element) {
  return finish(sourceBatches(root));
}

export function* sourceBatches(root: Element) {
  const anchors = new Map<string, Element>();
  const paragraphs = new Map<string, Element>();
  let scope: Scope = { part: '' };
  const boundaries = [{ el: root, scope }];
  let visited = 0;
  for (const el of root.querySelectorAll('[id],[name],.partHdr,.partNo,.Judg-1')) {
    if (++visited % INDEX_BATCH_SIZE === 0) yield;
    if (el.id && !anchors.has(el.id)) anchors.set(el.id, el);
    if (el.tagName === 'A') {
      const name = el.getAttribute('name');
      if (name && !anchors.has(name)) anchors.set(name, el);
    }
    const previous = scope;
    const section = sectionNumber(el);
    if (section) scope = { part: scope.part, section };
    const sub = /^pr(\d+[A-Z]*)-(?:ps|ss)(\w+)-$/i.exec(anchorName(el));
    if (sub) scope = { part: scope.part, section: sub[1], subsection: sub[2] };
    if (el.matches('.partHdr, .partNo')) scope = { part: cleanText(el) };
    if (scope !== previous) boundaries.push({ el, scope });
    if (el.classList.contains('Judg-1')) {
      const number = /^(\d+)\s/.exec(cleanText(el))?.[1];
      if (number && !paragraphs.has(number)) paragraphs.set(number, el);
    }
  }
  // only blocks with a relative reference or a defined term need a scope.
  function scopeAt(el: Element): Scope {
    let low = 0;
    let high = boundaries.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (el.compareDocumentPosition(boundaries[mid].el) & Node.DOCUMENT_POSITION_FOLLOWING)
        high = mid;
      else low = mid;
    }
    return boundaries[low].scope;
  }
  return { anchors, scopeAt, paragraphs };
}

export function sectionContext(el: Element): string | undefined {
  const root = el.closest('#legisContent');
  return root ? indexSource(root).scopeAt(el).section : undefined;
}

export function anchorName(el: Element): string {
  return el.id || el.getAttribute('name') || '';
}

export function sectionFromAnchor(value: string): string | undefined {
  const match = /^#?pr(\d+[A-Z]*)(?:-he|-(?:ss|ps)(\w+))?((?:-p\d\w+)*)-?$/i.exec(value);
  if (!match) return undefined;
  const limbs = (match[3] ?? '').replace(/-p\d(\w+)/g, '($1)');
  return match[1] + (match[2] ? '(' + match[2] + ')' : '') + limbs;
}

export function localTarget(
  root: Element,
  section: string,
  anchors?: Map<string, Element>
): Element | undefined {
  if (!isSectionReference(section)) return undefined;
  const base = 'pr' + section.split('(')[0].toUpperCase();
  const limbs = Array.from(section.matchAll(/\((\w+)\)/g), (m) => m[1]);
  const ids = [base + '-he-', base + '-'];
  let prefix = base;
  // Lettered paragraphs can sit directly under a section with no numbered subsection.
  if (limbs[0] && /^\d/.test(limbs[0])) {
    const subsection = limbs.shift();
    prefix += '-ps' + subsection;
    ids.unshift(prefix + '-', base + '-ss' + subsection + '-');
  }
  limbs.forEach((limb, i) => {
    prefix += '-p' + (i + 1) + limb;
    ids.unshift(prefix + '-');
  });
  for (const id of ids) {
    const target = anchors
      ? anchors.get(id)
      : root.querySelector('[id="' + id + '"], a[name="' + id + '"]');
    if (target) return target;
  }
  return undefined;
}

export function provisionText(target: Element): string {
  const sub = sectionFromAnchor(anchorName(target))?.includes('(');
  const heading = target.matches('td[class*="Hdr"]');
  if (sub && !heading) {
    const ownText = cleanText(target);
    if (ownText) return ownText.slice(0, 7000);
  }
  // A subsection heading can occupy its own table before the table containing its text.
  const root =
    (sub && !heading ? target.parentElement : target.closest('#legisContent')) ??
    target.ownerDocument.body;
  const walker = target.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
  );
  walker.currentNode = target;
  let out = '';
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (sub && heading && target.contains(node)) continue;
    if (node instanceof Element) {
      const subsection = /-(?:ss|ps)\w+-$/.test(anchorName(node));
      if (
        !target.contains(node) &&
        (sectionNumber(node) ||
          node.matches('.partHdr, .schedule') ||
          (subsection ? sub : node.matches('td[class*="Hdr"]')))
      )
        break;
      if (node.matches('tr,p,li,br,div')) out += '\n';
      else if (node.matches('td,th')) out += ' ';
    }
    if (node instanceof Text) out += node.data;
    if (out.length > 7000) break;
  }
  return out
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 7000);
}

export function sourceLink(value: string, base: string): string | undefined {
  try {
    const url = new URL(value, base);
    if (url.hostname === 'www.elitigation.sg')
      url.pathname = url.pathname.replace('/gdviewer/s/', '/gd/s/');
    return isSupportedUrl(url.href) ? url.href : undefined;
  } catch {
    return undefined;
  }
}
export function searchCandidates(
  doc: Document,
  base: string
): Array<{ title: string; url: string }> {
  const found = new Map<string, string>();
  doc.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => {
    const url = sourceLink(a.getAttribute('href') ?? '', base);
    if (url && cleanText(a) && !found.has(url)) found.set(url, cleanText(a));
  });
  return Array.from(found, ([url, title]) => ({ title, url }));
}
export function statuteVersion(doc: Document, url: string): string {
  const parsed = new URL(url);
  const revision = parsed.searchParams.get('RevDate');
  if (revision)
    return `Version requested: ${revision}. ${cleanText(doc.querySelector('.status-value'))}`;
  if (parsed.pathname.startsWith('/Act-Rev/'))
    return `Cited revised edition. ${cleanText(doc.querySelector('.revdHdr, .status-value'))}`;
  return `Current version — may differ from the version discussed. ${cleanText(doc.querySelector('.status-value'))}`;
}
export function provisionWarning(target: Element, requested: string): string {
  const actual = sectionFromAnchor(anchorName(target));
  if (!actual || !requested.includes('(')) return '';
  const parts = requested.match(/\(\w+\)/g)?.join('');
  if (!parts || actual.endsWith(parts)) return '';
  return (
    (actual.includes('(') ? 'Enclosing subsection' : 'Enclosing section') +
    ' context; no exact sub-provision anchor was found.'
  );
}

export function localPreview(
  target: Element,
  label: string,
  url: string,
  section?: string
): Preview {
  const statute = !!target.closest('#legisContent');
  return {
    kind: 'Cross-reference',
    title: label,
    text: statute ? provisionText(target) : cleanText(target),
    detail:
      (statute && provisionWarning(target, section ?? label)) ||
      'From this page and its displayed version',
    url,
  };
}

/** Only explicit edition links on SSO's own timeline establish a dated version. */
export function editionUrl(doc: Document, base: string, edition: string): string | undefined {
  const year = /\b(\d{4})\b/.exec(edition)?.[1];
  if (!year) return undefined;
  const instrument = new URL(base);
  const links: string[] = [];
  for (const a of Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    const context = cleanText(a.closest('li, tr') ?? a.parentElement);
    if (!new RegExp(`\\b${year}\\s*(?:Rev\\.?\\s*Ed|Revised Edition)`, 'i').test(context)) continue;
    const url = sourceLink(a.getAttribute('href') ?? '', base);
    if (!url) continue;
    const candidate = new URL(url);
    if (
      candidate.origin === instrument.origin &&
      candidate.pathname.toLowerCase() === instrument.pathname.toLowerCase() &&
      /^\d{8}$/.test(candidate.searchParams.get('RevDate') ?? '')
    )
      links.push(url);
  }
  return new Set(links).size === 1 ? links[0] : undefined;
}
export function paragraphPreview(
  root: Element,
  numbers: string[] = []
): { text: string; detail: string } {
  const paragraphs = indexSource(root).paragraphs;
  const missing = numbers.filter((n) => !paragraphs.has(n));
  const selected = numbers.length
    ? numbers.map((n) => paragraphs.get(n)).filter((el): el is Element => !!el)
    : Array.from(root.querySelectorAll('.Judg-1')).slice(0, 2);
  const text = selected.map(cleanText).join('\n\n');
  const found = numbers.filter((n) => paragraphs.has(n));
  return {
    text: text.slice(0, 7000) + (text.length > 7000 ? '…' : ''),
    detail: !numbers.length
      ? 'Opening paragraphs'
      : [
          found.length ? (found.length > 1 ? 'Paragraphs ' : 'Paragraph ') + found.join(', ') : '',
          missing.length ? 'Not found in this copy: ' + missing.join(', ') : '',
        ]
          .filter(Boolean)
          .join(' · '),
  };
}
