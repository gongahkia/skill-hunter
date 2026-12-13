import type { Reference, ReferenceMatch } from '@/types';
import {
  cleanText,
  escapeRegex,
  anchorName,
  sourceBatches,
  localTarget,
  sectionFromAnchor,
  sourceLink,
  sourceText,
  type Scope,
} from './sources';
import { sameVersion } from '@/utils/network';
import { definitionBatches, definitionFor, indexDefinitions } from './definitions';
import { finish } from './batches';

// Identifier aliases only: no statute text or case corpus is bundled.
const ACTS: Record<string, string> = {
  'Misuse of Drugs Act': 'MDA1973',
  'Penal Code': 'PC1871',
  'Criminal Procedure Code': 'CPC2010',
  'Personal Data Protection Act': 'PDPA2012',
  'Securities and Futures Act': 'SFA2001',
  'Companies Act': 'CoA1967',
  'Employment Act': 'EmA1968',
  'Road Traffic Act': 'RTA1961',
  'Income Tax Act': 'ITA1947',
  'Consumer Protection (Fair Trading) Act': 'CPFTA2003',
  'Arbitration Act': 'AA2001',
  'Small Claims Tribunals Act': 'SCTA1984',
  'Competition Act': 'CA2004',
  'State Courts Act': 'SCA1970',
  'Insolvency, Restructuring and Dissolution Act': 'IRDA2018',
};
export const GLOSSARY: Record<string, string> = {
  'SGHC(A)': 'Appellate Division of the High Court of Singapore',
  'SGHC(I)': 'Singapore International Commercial Court',
  SGCA: 'Court of Appeal of Singapore',
  SGHC: 'General Division of the High Court (High Court before 2 January 2021)',
  SGDC: 'District Court of Singapore',
  SGMC: 'Magistrate’s Court of Singapore',
  SGFC: 'Family Court of Singapore',
  SGHCF: 'Family Division of the High Court of Singapore',
  'SLR(R)': 'Singapore Law Reports (Reissue)',
  SLR: 'Singapore Law Reports',
};
// Sources: Judiciary Practice Directions, court abbreviations and report series tables.
export const GLOSSARY_SOURCE =
  'https://epd2013-supremecourt.judiciary.gov.sg/part-viii-documents-and-authorities-for-use-in-court';
// A title must start with a name. Lowercase prose between two mentions of "Act" is not a title.
const TITLE_WORD = String.raw`[A-Z][A-Za-z0-9’'&\-]*,?`;
const ACT_LABEL = String.raw`(?!(?:The\s+)?Act\b)${TITLE_WORD}\s+(?:(?:${TITLE_WORD}|of|and|for|the|in|to|on|&|\([^()]+\))\s+)*?(?:Act|Code|Regulations|Rules|Order)\b(?:\s+\d{4}\b)?`;
const EDITION = String.raw`(?:\s*\(([^)]*(?:Rev\.?\s*Ed|Revised Edition)[^)]*)\))?`;
const SECTION = String.raw`\d+[A-Z]*(?:\(\w+\))*`;
const GLOSSARY_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${Object.keys(GLOSSARY)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegex)
    .join('|')})(?![\\p{L}\\p{N}_])`,
  'gu'
);

export function normalizeAct(title: string): string {
  return title
    .trim()
    .replace(/^the\s+/i, '')
    .replace(/\s+\d{4}$/, '')
    .replace(/\s+/g, ' ');
}
function actYear(title: string): string | undefined {
  return /\s(\d{4})$/.exec(title.trim())?.[1];
}
function incompatibleAct(title: string): boolean {
  const year = actYear(title);
  const slug = ACTS[normalizeAct(title)];
  return !!(year && slug && !slug.endsWith(year));
}
export function matchesAct(title: string, candidate: string): boolean {
  return (
    normalizeAct(candidate).toLowerCase() === normalizeAct(title).toLowerCase() &&
    (!actYear(title) || actYear(candidate) === actYear(title))
  );
}
export function knownActUrl(title: string): string | undefined {
  const slug = ACTS[normalizeAct(title)];
  return slug && !incompatibleAct(title)
    ? `https://sso.agc.gov.sg/Act/${slug}?WholeDoc=1`
    : undefined;
}
export function caseUrl(citation: string): string | undefined {
  const m = /^\[(\d{4})\]\s+(SG[A-Z]+(?:\([AI]\))?)\s+(\d+)$/.exec(citation.trim());
  return m
    ? `https://www.elitigation.sg/gd/s/${m[1]}_${m[2]?.replace(/[()]/g, '')}_${m[3]}`
    : undefined;
}
const ALIAS_OPENER = /\((?:the\s+)?[“"](?:the\s+)?[A-Z]/;
function aliasContext(root: Element) {
  const aliases = new Map<string, string>();
  const versions = new Map<string, string>();
  // sourceText inserts block separators, so it cannot create a missing alias opener.
  if (!ALIAS_OPENER.test(root.textContent ?? '')) return { aliases, versions };
  const pattern = new RegExp(
    String.raw`\b(${ACT_LABEL})${EDITION}(?:\s*\((?:c|Cap)\.?\s+\d+[A-Z]?\))?\s*\((?:the\s+)?[“"](?:the\s+)?([A-Z][A-Z0-9]{1,12}|[A-Z][a-z]+ (?:Act|Code|Rules|Regulations))[”"]\)`,
    'g'
  );
  for (const [, name, edition, alias] of sourceText(root, ';').matchAll(pattern)) {
    const title = name.replace(/^(?:(?:Under|See|In|Pursuant to)\s+)?(?:[Tt]he\s+)?/, '');
    const prior = aliases.get(alias);
    const version = versions.get(alias);
    // An empty value records a conflict even if one of the declarations appears again.
    if (
      incompatibleAct(title) ||
      (prior !== undefined && prior !== title) ||
      (edition && version && edition !== version)
    ) {
      aliases.set(alias, '');
      versions.delete(alias);
    } else {
      aliases.set(alias, title);
      if (edition) versions.set(alias, edition);
    }
  }
  return { aliases, versions };
}
export function actAliases(root: Element): Map<string, string> {
  return aliasContext(root).aliases;
}

function statuteContext(root: Element) {
  const { aliases, versions } = aliasContext(root);
  const aliasLabels = [...aliases.keys()].filter((key) => aliases.get(key)).map(escapeRegex);
  const actLabel = aliasLabels.length
    ? `(?:${ACT_LABEL}|(?:${aliasLabels.join('|')})\\b)`
    : ACT_LABEL;
  const statutory = new RegExp(
    String.raw`\b(?:[Ss]ections?|[Ss]s?\.?)\s+(${SECTION})(?:\s+(?:and|to)\s+(${SECTION}))?\s+(?:of\s+)?(?:the\s+)?(${actLabel})${EDITION}`,
    'g'
  );
  const attributed = new RegExp(
    String.raw`[“"]([^”"]+)[”"]\s+(?:as defined in|within the meaning of)\s+(?:the\s+)?(${actLabel})${EDITION}`,
    'g'
  );
  return { aliases, versions, statutory, attributed };
}

function* statuteCitations(text: string, context: ReturnType<typeof statuteContext>) {
  for (const m of text.matchAll(context.statutory)) {
    const [, section, sectionEnd, title, edition] = m;
    const act = context.aliases.get(title) ?? title;
    if (!act || incompatibleAct(act)) continue;
    yield {
      start: m.index ?? 0,
      label: m[0],
      act,
      section,
      sectionEnd,
      version: edition || context.versions.get(title),
    };
  }
}

export function citesProvision(root: Element, act: string, section: string): boolean {
  for (const citation of statuteCitations(sourceText(root, ';'), statuteContext(root))) {
    if (citation.section !== section && !citation.section.startsWith(section + '(')) continue;
    if (actYear(act) ? matchesAct(citation.act, act) : matchesAct(act, citation.act)) return true;
  }
  return false;
}

export function referenceContext(root: Element) {
  return finish(referenceBatches(root));
}

export function* referenceBatches(root: Element) {
  const definitions = yield* definitionBatches(root);
  const terms = [...new Set(definitions.map((d) => d.term))].sort((a, b) => b.length - a.length);
  const defined = terms.length
    ? new RegExp(
        String.raw`(?<![\p{L}\p{N}_])(?:${terms.map((t) => escapeRegex(t).replace(/ /g, '\\s+')).join('|')})(?![\p{L}\p{N}_])`,
        'giu'
      )
    : undefined;
  return {
    ...statuteContext(root),
    definitions,
    terms: indexDefinitions(definitions),
    defined,
    ...(yield* sourceBatches(root)),
  };
}

export type ReferenceContext = ReturnType<typeof referenceContext>;

export function* unchangedDeclarations(
  root: Element,
  block: Element,
  context: ReferenceContext
): Generator<void, boolean> {
  if (context.aliases.size || ALIAS_OPENER.test(block.textContent ?? '')) return false;
  if (
    !root.contains(block) ||
    (block.parentElement === root && !block.nextSibling && !block.querySelector('.def'))
  )
    return true;
  // even a plain paragraph can introduce the scope of a later definition table.
  const definitions = yield* definitionBatches(root);
  return (
    definitions.length === context.definitions.length &&
    definitions.every(
      ({ text, scope }, i) =>
        text === context.definitions[i].text && scope === context.definitions[i].scope
    )
  );
}

function nativeReference(
  href: string,
  text: string,
  url: string,
  root: Element,
  context: ReferenceContext
): Omit<Reference, 'label'> | undefined {
  const parsed = new URL(href);
  let fragment: string;
  try {
    fragment = decodeURIComponent(parsed.hash.slice(1));
  } catch {
    return undefined;
  }
  const fromLink = sectionFromAnchor(fragment || parsed.searchParams.get('ProvIds') || '');
  const fromLabel = /\b(?:sections?|s\.?)\s+(\d+[A-Z]*(?:\(\w+\))*)/i.exec(text)?.[1];
  const section =
    fromLabel && (!fromLink || fromLabel.startsWith(fromLink + '('))
      ? fromLabel
      : fromLink || fromLabel;
  const target = fragment && sameVersion(href, url) && context.anchors.get(fragment);
  if (target) {
    if (section && fromLink && section !== fromLink) {
      const precise = localTarget(root, section, context.anchors);
      if (precise) {
        parsed.hash = anchorName(precise);
        return { kind: 'local', target: precise, section, url: parsed.href };
      }
    }
    return { kind: 'local', target, section, url: href };
  }
  return { kind: parsed.hostname === 'sso.agc.gov.sg' ? 'statute' : 'case', url: href, section };
}
export function detectReferences(
  text: string,
  el: Element,
  root: Element,
  url: string,
  context = referenceContext(root)
): ReferenceMatch[] {
  const results: ReferenceMatch[] = [];
  // earlier matchers have priority. check occupied offsets without searching every prior citation.
  let occupied: Uint8Array | undefined;
  const add = (start: number, label: string, reference: Omit<Reference, 'label'>): void => {
    const end = start + label.length;
    occupied ??= new Uint8Array(text.length);
    for (let i = start; i < end; i++) if (occupied[i]) return;
    occupied.fill(1, start, end);
    results.push({ start, end, reference: { ...reference, label } });
  };
  const anchor = el.closest('a[href]');
  if (anchor) {
    const href = sourceLink(anchor.getAttribute('href') ?? '', url);
    const native = href && nativeReference(href, text, url, root, context);
    if (native) add(0, text, native);
    return results;
  }
  const { aliases, versions, anchors } = context;
  let scope: Scope | undefined;
  for (const { start, label, ...citation } of statuteCitations(text, context)) {
    add(start, label, {
      kind: 'statute',
      ...citation,
      url: knownActUrl(citation.act),
      quote: quotedProvision(el, citation.section),
    });
  }
  for (const m of text.matchAll(
    /\[\d{4}\]\s+(?:SG[A-Z]+(?:\([AI]\))?\s+\d+|\d+\s+SLR(?:\(R\))?\s+\d+)/g
  )) {
    const prefix = text.slice(0, m.index);
    const italicName = Array.from(el.querySelectorAll('i,em,.font-italic'))
      .map(cleanText)
      .reverse()
      .find((name) => /\sv\s/.test(name) && prefix.trimEnd().endsWith(name));
    const caseName = italicName || caseNameBefore(prefix);
    const tail = text.slice((m.index ?? 0) + m[0].length);
    const pinpoint = /^(?:\s*\([^)]*\))?\s+at\s+\[(\d+)\](?:\s*[–—-]\s*\[(\d+)\])?/.exec(tail);
    const paragraphs = pinpoint
      ? Array.from(
          {
            length: Math.min(
              3,
              Math.max(1, Number(pinpoint[2] || pinpoint[1]) - Number(pinpoint[1]) + 1)
            ),
          },
          (_, i) => String(Number(pinpoint[1]) + i)
        )
      : undefined;
    add(m.index ?? 0, m[0], { kind: 'case', url: caseUrl(m[0]), caseName, paragraphs });
  }
  for (const m of text.matchAll(
    /\b(sections?|ss?\.?)\s+(\d+[A-Z]*(?:\(\w+\))*)|\b(subsections?|paragraphs?|paras?\.?)\s+((?:\(\w+\))+)/gi
  )) {
    // An unresolved external citation must not become an incorrect local link.
    const tail = text.slice((m.index ?? 0) + m[0].length);
    if (/^\s+(?:of\s+)?(?:the\s+)?[A-Z]/.test(tail) && !/^\s+(?:and|or)\b/.test(tail)) continue;
    if (!m[2]) scope ??= context.scopeAt(el);
    const paragraph = /^para/i.test(m[3] ?? '') && /^\([a-z]/i.test(m[4] ?? '');
    const parent = paragraph && scope?.subsection ? '(' + scope.subsection + ')' : '';
    const section = m[2] || (scope?.section ?? '') + parent + (m[4] ?? '');
    const target = localTarget(root, section, anchors);
    if (target)
      add(m.index ?? 0, m[0], {
        kind: 'local',
        target,
        section,
        url: `${url.split('#')[0]}#${anchorName(target)}`,
      });
  }
  if (root.id === 'divJudgement') {
    for (const m of text.matchAll(
      /\b(?:paragraphs?|paras?\.?)\s+(?:\[(\d+)\]|(\d+))(?![\w\]]|\.\d)|\babove at\s+\[(\d+)\]|\bat\s+\[(\d+)\]\s+(?:above|below)\b/gi
    )) {
      const target = context.paragraphs.get(m[1] || m[2] || m[3] || m[4]);
      if (target) add(m.index ?? 0, m[0], { kind: 'local', target, url });
    }
  }
  // Reserve explicit attributions before matching local homonyms.
  for (const m of text.matchAll(context.attributed)) {
    const [, term, title, edition] = m;
    const act = aliases.get(title) ?? title;
    if (!act || incompatibleAct(act)) continue;
    add(m.index ?? 0, m[0], {
      kind: 'definition',
      act,
      text: term,
      url: knownActUrl(act),
      version: edition || versions.get(title),
    });
  }
  if (context.defined && !el.closest('.def')) {
    for (const m of text.matchAll(context.defined)) {
      if (
        /^[”"]\s+(?:as defined in|within the meaning of)\b/i.test(
          text.slice((m.index ?? 0) + m[0].length)
        )
      )
        continue;
      scope ??= context.scopeAt(el);
      const def = definitionFor(m[0], el, root, context.terms, scope);
      if (def) add(m.index ?? 0, m[0], { kind: 'definition', text: def.text, url });
    }
  }
  for (const m of text.matchAll(GLOSSARY_PATTERN))
    add(m.index ?? 0, m[0], { kind: 'abbreviation', text: GLOSSARY[m[0]], url: GLOSSARY_SOURCE });
  return results.sort((a, b) => a.start - b.start);
}

/** Case names are taken from the citation's own surrounding text, never guessed from a report number. */
export function caseNameBefore(prefix: string): string | undefined {
  const last =
    prefix
      .split(/[;:!?]/)
      .pop()
      ?.replace(/.*\b(?:see|in|from)\s+(?=[A-Z])/g, '')
      .trim() ?? '';
  const match = /([A-Z][A-Za-z0-9 &'’.,()-]*?\s+v\s+[A-Z][A-Za-z0-9 &'’.,()-]*)$/.exec(last);
  return match?.[1]?.replace(/^.*\(\s*(?=[A-Z])/, '').trim();
}
function quotedProvision(el: Element, section: string): string | undefined {
  const block = el.closest('.Judg-1');
  if (!block) return undefined;
  const quotes: string[] = [];
  let next = block.nextElementSibling;
  while (next && /\bJudg-Quote-\d+\b/.test(next.className)) {
    quotes.push(cleanText(next));
    next = next.nextElementSibling;
  }
  if (
    !quotes.some((line) =>
      new RegExp(`^${escapeRegex(section.replace(/\(.*/, ''))}\\s*[.．—–]`).test(line)
    )
  )
    return undefined;
  return quotes.join('\n').slice(0, 7000);
}
