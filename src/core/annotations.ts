import type { Reference, ReferenceMatch } from '@/types';
import { ANNOTATION_ATTR } from '@/utils/constants';
import {
  detectReferences,
  referenceBatches,
  unchangedDeclarations,
  type ReferenceContext,
} from './references';

const SKIP =
  'br,hr,script,style,noscript,textarea,input,select,button,pre,code,nav,[class*="prov"][class*="Hdr"],[contenteditable]:not([contenteditable="false"]),[hidden],[aria-hidden="true"],#skill-hunter-previews';
const BLOCK =
  'div,section,.def,p,td,th,li,blockquote,h1,h2,h3,h4,h5,h6,.Judg-1,.Judg-Quote-0,.Judg-List-1';
const LANDMARK = '[id],[name],.def,.partHdr,.partNo,.Judg-1';
const BATCH_SIZE = 64;
const WRAP_ADJUSTMENT = '-0.02px';
type CellSize = { width: number; height: number };

// only a self-contained edit can reuse other blocks' anchors and scope boundaries.
function editedBlock(root: Element, change: MutationRecord): Element | undefined {
  if (root.id !== 'legisContent' || change.type === 'attributes') return;
  const nodes = [...change.addedNodes, ...change.removedNodes];
  for (const node of nodes) {
    if (node instanceof Element && (node.matches(LANDMARK) || node.querySelector(LANDMARK))) return;
  }
  if (
    change.target === root &&
    !change.nextSibling &&
    nodes.length === 1 &&
    nodes[0] instanceof HTMLParagraphElement &&
    !nodes[0].matches(SKIP)
  )
    return nodes[0];
  const target = change.target instanceof Element ? change.target : change.target.parentElement;
  const block = target?.closest('p,td,th,li');
  if (
    !block ||
    target?.closest('.partHdr,.partNo') ||
    !root.contains(block) ||
    !block.textContent ||
    block.closest(SKIP + ',a[href],.def,.partHdr,.partNo')
  )
    return;
  return block;
}

function unwrap(spans: Iterable<Element>): void {
  const parents = new Set<Node>();
  for (const span of spans) {
    if (span.parentNode) parents.add(span.parentNode);
    if (span.firstChild && !span.firstChild.nextSibling) span.replaceWith(span.firstChild);
    else span.replaceWith(...Array.from(span.childNodes));
  }
  parents.forEach((parent) => parent.normalize());
}

export class Annotations {
  private references = new Map<Element, Reference>();
  private context?: ReferenceContext;
  private counter = 0;
  private groupIds = new WeakMap<Element, string>();
  private wrapObservers = new Map<HTMLTableCellElement, ResizeObserver>();
  constructor(
    readonly root: HTMLElement,
    private url: string
  ) {}

  reference(el: Element): Reference | undefined {
    return this.references.get(el);
  }

  private *textRuns(root: Element = this.root) {
    let current: { block: Element; nodes: Text[] } | undefined;
    // even an empty block separates text runs. a native link keeps its own label together.
    const skipped = new Set(root.querySelectorAll(SKIP));
    const boundaries = new Set(root.querySelectorAll(BLOCK + ',a[href]'));
    const walker = root.ownerDocument.createTreeWalker(
      root,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
    );
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node instanceof Element) {
        const skip = skipped.has(node);
        if (!skip && (!boundaries.has(node) || current?.block.tagName === 'A')) continue;
        if (current) yield current;
        current = undefined;
        if (skip) {
          while (walker.lastChild()) continue;
        }
        continue;
      }
      const text = node as Text;
      let parent = text.parentElement;
      if (parent && this.references.has(parent)) parent = parent.parentElement;
      if (!parent || !text.data) continue;
      const block = parent.closest('a[href]') ?? parent.closest(BLOCK) ?? parent;
      if (!current || current.block !== block) {
        if (current) yield current;
        current = { block, nodes: [] };
      }
      current.nodes.push(text);
    }
    if (current) yield current;
  }

  scan(
    deadline = Infinity,
    batches?: Generator<void>,
    change?: MutationRecord
  ): Generator<void> | undefined {
    batches ??= this.scanBatches(change);
    while (!batches.next().done) {
      if (performance.now() >= deadline) return batches;
    }
    return undefined;
  }

  private *scanBatches(change?: MutationRecord): Generator<void> {
    if (this.root.matches(SKIP)) {
      this.clear();
      return;
    }
    let local = change && editedBlock(this.root, change);
    const previous = this.context;
    this.context = undefined;
    if (local && (!previous || !(yield* unchangedDeclarations(this.root, local, previous))))
      local = undefined;
    const context = (local && previous) || (yield* referenceBatches(this.root));
    if (!local && context.anchors.size >= BATCH_SIZE) yield;
    // keep the read phase free of DOM writes so yielding does not repeatedly lay out long tables.
    const runs: { block: Element; nodes: Text[]; matches: ReferenceMatch[] }[] = [];
    const sizes = new Map<HTMLTableCellElement, CellSize>();
    let visited = 0;
    for (const { block, nodes } of this.textRuns(local)) {
      if (local && !this.root.contains(local)) break;
      if (++visited % BATCH_SIZE === 0) yield;
      const text = nodes.length === 1 ? nodes[0].data : nodes.map((node) => node.data).join('');
      if (!text.trim()) continue;
      const matches = detectReferences(text, block, this.root, this.url, context);
      if (!matches.length) continue;
      runs.push({ block, nodes, matches });
      const cell = this.root.id === 'legisContent' && block.closest('td');
      if (cell && !sizes.has(cell))
        sizes.set(cell, { width: cell.offsetWidth, height: cell.offsetHeight });
    }
    if (visited >= BATCH_SIZE) yield;
    // keep every live span reachable if a page edit or disable interrupts a batch.
    const stale = this.previousSpans(local, change);
    let written = 0;
    for (const { block, nodes, matches } of runs) {
      yield* this.wrap(block, nodes, matches, stale);
      if (++written % BATCH_SIZE === 0) yield;
    }
    unwrap(stale);
    for (const span of stale) this.references.delete(span);
    this.restoreWrapping(sizes);
    this.context = context;
  }

  private restoreWrapping(sizes: Map<HTMLTableCellElement, CellSize>): void {
    // splitting a line at inline boundaries can round its width up by a fraction of a pixel.
    // try a subpixel adjustment on our spans only when a fixed-width cell gained one line.
    const trials = [];
    for (const [cell, before] of sizes) {
      const expanded = cell.offsetHeight;
      const growth = expanded - before.height;
      if (growth <= 1 || before.width !== cell.offsetWidth) continue;
      const line = parseFloat(getComputedStyle(cell).lineHeight);
      if (!Number.isFinite(line) || Math.abs(growth - line) > 1) continue;
      const spans = Array.from(cell.querySelectorAll('span')).filter(
        (span) =>
          this.references.has(span) && span.closest('td') === cell && !span.style.marginInlineEnd
      );
      if (spans.length) trials.push({ cell, spans, before, expanded });
    }
    // batch writes, then keep only adjustments that recover the original dimensions.
    for (const { spans } of trials)
      for (const span of spans) span.style.marginInlineEnd = WRAP_ADJUSTMENT;
    const restored = trials.map(
      ({ cell, before }) => cell.offsetHeight === before.height && cell.offsetWidth === before.width
    );
    trials.forEach(({ cell, before, spans, expanded }, i) => {
      const undo = () => spans.forEach((span) => span.style.removeProperty('margin-inline-end'));
      if (!restored[i]) return undo();
      if (typeof ResizeObserver === 'undefined') return;
      this.wrapObservers.get(cell)?.disconnect();
      const observer = new ResizeObserver(() => {
        if (this.wrapObservers.get(cell) !== observer) return;
        if (!cell.isConnected || spans.some((s) => !this.references.has(s) || !cell.contains(s)))
          return stop();
        const sameWidth = cell.offsetWidth === before.width;
        const applied = spans[0].style.marginInlineEnd === WRAP_ADJUSTMENT;
        if (applied === sameWidth) {
          if (applied && cell.offsetHeight !== before.height) stop();
          return;
        }
        observer.disconnect();
        // only retry a measured wrap if the original width and extra line both return.
        if (!sameWidth) undo();
        else {
          if (cell.offsetHeight !== expanded) return stop();
          for (const span of spans) span.style.marginInlineEnd = WRAP_ADJUSTMENT;
          if (cell.offsetWidth !== before.width || cell.offsetHeight !== before.height)
            return stop();
        }
        // avoid observing the resize caused by the correction itself.
        window.requestAnimationFrame(() => {
          if (this.wrapObservers.get(cell) === observer) observer.observe(cell);
        });
      });
      const stop = (): void => {
        observer.disconnect();
        this.wrapObservers.delete(cell);
        undo();
      };
      this.wrapObservers.set(cell, observer);
      observer.observe(cell);
    });
  }

  private previousSpans(local?: Element, change?: MutationRecord) {
    if (!local || !change) return new Set(this.references.keys());
    const stale = new Set<Element>();
    for (const node of [local, ...change.removedNodes]) {
      if (!(node instanceof Element)) continue;
      if (this.references.has(node)) stale.add(node);
      for (const span of node.querySelectorAll('span')) {
        if (this.references.has(span)) stale.add(span);
      }
    }
    return stale;
  }

  private *wrap(block: Element, nodes: Text[], matches: ReferenceMatch[], stale: Set<Element>) {
    const link = block.matches('a[href]');
    let offset = 0;
    let index = 0;
    let id = '';
    // walk both ordered lists once. build replacements off-page and write each text node once.
    for (const node of nodes) {
      const data = node.data;
      const end = offset + data.length;
      let cursor = 0;
      let fragment: DocumentFragment | undefined;
      while (index < matches.length && matches[index].start < end) {
        const match = matches[index];
        const start = Math.max(0, match.start - offset);
        const stop = Math.min(end, match.end) - offset;
        const first = match.start >= offset;
        let span = node.parentElement;
        if (
          span &&
          this.references.has(span) &&
          span.childNodes.length === 1 &&
          start === 0 &&
          stop === data.length
        ) {
          // keep focused triggers connected while refreshing their preview data.
          stale.delete(span);
        } else {
          fragment ??= document.createDocumentFragment();
          if (cursor < start) fragment.append(data.slice(cursor, start));
          span = document.createElement('span');
          span.className = 'skill-hunter-reference';
          span.textContent = data.slice(start, stop);
          fragment.append(span);
          cursor = stop;
        }
        this.references.set(span, match.reference);
        // stable first-span IDs also keep groups distinct during an interrupted rescan.
        if (first) {
          id = this.groupIds.get(span) ?? String(++this.counter);
          this.groupIds.set(span, id);
        }
        if (span.getAttribute(ANNOTATION_ATTR) !== id) span.setAttribute(ANNOTATION_ATTR, id);
        if (first && !link) {
          if (span.tabIndex !== 0) span.tabIndex = 0;
          if (span.getAttribute('role') !== 'button') span.setAttribute('role', 'button');
          const label = `${match.reference.label}: preview`;
          if (span.getAttribute('aria-label') !== label) span.setAttribute('aria-label', label);
        } else {
          span.removeAttribute('tabindex');
          span.removeAttribute('role');
          span.removeAttribute('aria-label');
        }
        if (match.end > end) break;
        index++;
        if (index % 128 === 0) yield;
      }
      if (fragment) {
        if (cursor < data.length) fragment.append(data.slice(cursor));
        node.replaceWith(fragment);
      }
      offset = end;
      if (index === matches.length) break;
    }
  }

  clear(): void {
    this.context = undefined;
    for (const observer of this.wrapObservers.values()) observer.disconnect();
    this.wrapObservers.clear();
    unwrap(this.references.keys());
    this.references.clear();
  }
}
