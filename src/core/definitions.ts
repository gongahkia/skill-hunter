import { cleanText, indexSource, sectionNumber, type Scope } from './sources';
import { finish, INDEX_BATCH_SIZE } from './batches';
export interface ScopedDefinition {
  term: string;
  text: string;
  scope: string;
}

export function extractDefinitions(root: Element): ScopedDefinition[] {
  return finish(definitionBatches(root));
}

export function* definitionBatches(root: Element) {
  const result: ScopedDefinition[] = [];
  let intro = '',
    section = '',
    part = '';
  let scope = '';
  let excluded: Element | null = null;
  const walker = root.ownerDocument.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
  );
  let visited = 0;
  // jump over sections with no definitions. only read text leading up to a definition.
  for (const node of root.querySelectorAll('.partHdr, .partNo, .def, [id^="pr" i]')) {
    if (++visited % INDEX_BATCH_SIZE === 0) yield;
    if (excluded?.contains(node)) continue;
    if (node.matches('.partHdr, .partNo')) {
      part = cleanText(node);
      intro = scope = '';
      walker.currentNode = node;
      continue;
    }
    const heading = sectionNumber(node);
    const boundary =
      heading && (/-he-$/i.test(node.id) || node.matches('[class*="prov"][class*="Hdr"]'));
    if (boundary) {
      section = heading;
      intro = scope = '';
    } else if (node.matches('.def')) {
      while (walker.nextNode() && walker.currentNode !== node) {
        if (++visited % INDEX_BATCH_SIZE === 0) yield;
        const current = walker.currentNode;
        if (current instanceof Text) intro += current.data;
        else if (current instanceof Element && current.matches('div,p,br,td,th,tr,li,section'))
          intro += ' ';
      }
    } else continue;
    excluded = node;
    walker.currentNode = node;
    while (walker.lastChild()) continue;
    if (boundary) continue;
    const text = cleanText(node);
    const term = /^[“"]([^”"]+)[”"]/.exec(text)?.[1];
    if (!term) continue;
    const introductions = intro
      .replace(/\s+/g, ' ')
      .match(
        /\b(?:this section|this regulation|this Part|this Act|these Regulations|these Rules|this Order)\b/gi
      );
    intro = '';
    const latest = introductions?.pop()?.toLowerCase();
    if (latest === 'this section' || latest === 'this regulation') scope = 'section:' + section;
    else if (latest === 'this part') scope = 'part:' + part;
    else if (latest) scope = 'act';
    if (scope) result.push({ term, text, scope });
  }
  return result;
}

export function indexDefinitions(definitions: ScopedDefinition[]) {
  const terms = new Map<string, Map<string, ScopedDefinition | null>>();
  for (const definition of definitions) {
    const key = definition.term.toLocaleLowerCase();
    let scopes = terms.get(key);
    if (!scopes) {
      scopes = new Map<string, ScopedDefinition | null>();
      terms.set(key, scopes);
    }
    const prior = scopes.get(definition.scope);
    // a conflict in a nearer scope must also mask a broader definition.
    if (prior === undefined) scopes.set(definition.scope, definition);
    else if (prior?.text !== definition.text) scopes.set(definition.scope, null);
  }
  return terms;
}

export function definitionFor(
  term: string,
  el: Element,
  root: Element,
  definitions: ScopedDefinition[] | ReturnType<typeof indexDefinitions>,
  context: Scope = indexSource(root).scopeAt(el)
): ScopedDefinition | undefined {
  const index = Array.isArray(definitions) ? indexDefinitions(definitions) : definitions;
  const scopes = index.get(term.replace(/\s+/g, ' ').toLocaleLowerCase());
  if (!scopes) return undefined;
  for (const scope of ['section:' + context.section, 'part:' + context.part, 'act']) {
    const found = scopes.get(scope);
    if (found !== undefined) return found ?? undefined;
  }
  return undefined;
}
