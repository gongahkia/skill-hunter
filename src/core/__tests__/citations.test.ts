import { Annotations } from '../annotations';
import { actAliases, detectReferences, knownActUrl } from '../references';
import {
  editionUrl,
  localPreview,
  localTarget,
  paragraphPreview,
  provisionText,
  sectionFromAnchor,
} from '../sources';

const url = 'https://sso.agc.gov.sg/Act/Demo?WholeDoc=1';
function judgment(text: string) {
  document.body.innerHTML =
    '<div id="divJudgement"><p class="Judg-1">2 Two</p><p class="Judg-1">9 Nine</p>' +
    '<p class="Judg-1">20 Twenty</p><p class="Judg-1">54 Fifty-four</p><p></p></div>';
  const root = document.getElementById('divJudgement') as HTMLElement;
  const p = root.lastElementChild as Element;
  p.textContent = text;
  return detectReferences(text, p, root, 'https://www.elitigation.sg/gd/s/2024_SGCA_12').map(
    (match) => match.reference
  );
}

it.each(['paras 2.32.2', 'para 9.19', 'para 20.116', 'paragraph 20A', 'para [9.19]'])(
  'does not turn a prefix of %s into a local paragraph',
  (citation) => {
    expect(judgment('See a commentary at ' + citation + '.')).toEqual([]);
  }
);
it.each([
  ['at [54] above', '54 Fifty-four'],
  ['above at [9]', '9 Nine'],
  ['paragraph [20]', '20 Twenty'],
  ['para 2.', '2 Two'],
])('keeps valid references like %s', (citation, expected) => {
  expect(judgment(citation)[0]?.target?.textContent).toBe(expected);
});
it('reports missing pinpoints and includes only the paragraphs available', () => {
  judgment('');
  const result = paragraphPreview(document.body, ['2', '3', '9']);
  expect(result.text).toBe('2 Two\n\n9 Nine');
  expect(result.detail).toMatch(/missing|unavailable|not found/i);
  expect(result.detail).toContain('3');
});
it('declines a conflicting Act year and keeps a matching year', () => {
  expect(knownActUrl('Arbitration Act 1996')).toBeUndefined();
  expect(judgment('Under s 68(3) of the Arbitration Act 1996 (c 23) (“the English Act”)')).toEqual(
    []
  );
  expect(judgment('Section 21 of the Arbitration Act 2001.')[0]?.url).toBe(
    'https://sso.agc.gov.sg/Act/AA2001?WholeDoc=1'
  );
});
it('keeps prose outside titles and resolves an introduced alias with its edition', () => {
  const refs = judgment(
    'We refer to the Arbitration Act 2001 (2020 Rev Ed) (the “AA”). See s 21 of the AA.'
  );
  expect(refs[0]).toMatchObject({ act: 'Arbitration Act 2001', version: '2020 Rev Ed' });
  expect(
    judgment('See s 44 of the Act, which provides that an award under the Act is final.')
  ).toEqual([]);
});
it('keeps an ambiguous alias ambiguous even if one Act is repeated', () => {
  const refs = judgment('Alpha Act (“AA”). Beta Act (“AA”). Alpha Act (“AA”). See s 5 of the AA.');
  expect(actAliases(document.body).get('AA')).toBeFalsy();
  expect(refs).toEqual([]);
});
it('accepts only timeline entries for the same instrument', () => {
  document.body.innerHTML =
    '<ul><li><a href="/Act/Other?RevDate=20211231">2020 Revised Edition</a></li></ul>';
  expect(editionUrl(document, url, '2020 Rev Ed')).toBeUndefined();
});

function statute(link: string) {
  document.body.innerHTML =
    '<div id="legisContent"><p>In this Act —</p><p class="def">“worker” means local;</p>' +
    '<h2 id="pr8-" class="prov1Hdr">Heading</h2><p>First subsection</p>' +
    '<a name="pr8-ps10-"></a><table><tr><td class="prov2Txt">(10) Requested text.' +
    '<table><tr id="pr8-ps10-p1a-"><td>(a)</td><td>First limb</td></tr></table></td></tr></table>' +
    '<a name="pr8-ps11-"></a><p>(11) Next subsection</p><p id="use">' +
    link +
    '</p></div>';
  const root = document.getElementById('legisContent') as HTMLElement;
  const annotations = new Annotations(root, url);
  annotations.scan();
  const span = root.querySelector('#use [data-skill-hunter-reference]') as Element;
  return { root, ref: annotations.reference(span) };
}

it('distinguishes the local page from another revision with the same path and fragment', () => {
  const { ref } = statute('<a href="?WholeDoc=1&amp;RevDate=19991231#pr8-">section 8</a>');
  expect(ref).toMatchObject({ kind: 'statute', section: '8', url: url + '&RevDate=19991231#pr8-' });
  expect(ref?.target).toBeUndefined();
  expect(statute('<a href="#pr%38-">section 8</a>').ref?.kind).toBe('local');
});
it('gives a specifically attributed definition priority over a local homonym', () => {
  const { ref } = statute('“worker” as defined in the Employment Act 1968.');
  expect(ref).toMatchObject({ kind: 'definition', act: 'Employment Act 1968', text: 'worker' });
});
it('honors a named SSO anchor and stops before the following subsection', () => {
  const { root, ref } = statute('Read section&nbsp;8(10).');
  expect(ref?.url).toBe(url + '#pr8-ps10-');
  expect(ref?.target).toBe(root.querySelector('a[name="pr8-ps10-"]'));
  const preview = localPreview(ref?.target as Element, 'section 8(10)', url);
  expect(preview.text).toContain('Requested text');
  expect(preview.text).toContain('First limb');
  expect(preview.text).not.toMatch(/First subsection|Next subsection/);
  expect(preview.detail).not.toMatch(/enclosing/i);
  expect(provisionText(localTarget(root, '8(10)(a)') as Element)).toBe('(a) First limb');
});
it.each(['8(8)', '8(10)(z)', '8(10)(a)(i)'])('discloses a fallback for section %s', (section) => {
  const { ref } = statute('See section ' + section + '.');
  expect(localPreview(ref?.target as Element, 'section ' + section, url).detail).toMatch(
    /enclosing/i
  );
});
it('keeps an external subsection fragment even if its label has no number', () => {
  const { ref } = statute('<a href="/Act/Other#pr3-ss1-">relevant provision</a>');
  expect(ref).toMatchObject({ kind: 'statute', section: '3(1)' });
});

it('resolves named aliases with their own editions and declines aliases of foreign instruments', () => {
  const refs = judgment(
    'Under the Arbitration Act (Cap 10, 1985 Rev Ed) (“the Old Act”), s 29(1) of the Old Act applies. The Arbitration Act 1996 (c 23) (“the English Act”) is cited in s 67 of the English Act.'
  );
  expect(refs).toHaveLength(1);
  expect(refs[0]).toMatchObject({
    act: 'Arbitration Act',
    section: '29(1)',
    version: 'Cap 10, 1985 Rev Ed',
  });
});
it('declines a short name that is used for two editions', () => {
  const refs = judgment(
    'The Arbitration Act (1985 Rev Ed) (“AA”). Arbitration Act (2020 Rev Ed) (“AA”). See s 29 of the AA.'
  );
  expect(refs).toEqual([]);
});
it('does not use a local homonym for a reference explicitly attributed to an incompatible instrument', () => {
  const { root } = statute('“worker” as defined in the Arbitration Act 1996.');
  expect(root.querySelector('#use span')).toBeNull();
});

it('uses the precise provision in a link label when its own fragment points to the parent', () => {
  const { ref, root } = statute('<a href="#pr8-">section 8(10)</a>');
  expect(ref?.url).toBe(url + '#pr8-ps10-');
  expect(ref?.target).toBe(root.querySelector('a[name="pr8-ps10-"]'));
  expect(root.querySelector('#use a')?.getAttribute('href')).toBe('#pr8-');
});

it('keeps a preceding unnamed Act out of an introduced title', () => {
  const refs = judgment(
    'The Act and the International Arbitration Act (Cap 143A, 2002 Rev Ed) (“the IAA”) apply. See s 19(B)(1) of the IAA.'
  );
  expect(refs[0]).toMatchObject({
    act: 'International Arbitration Act',
    version: 'Cap 143A, 2002 Rev Ed',
  });
});

it('reads the body following a subsection heading and stops at its sibling', () => {
  document.body.innerHTML =
    '<div id="legisContent"><h2 id="pr390-">Section heading</h2>' +
    '<p>(1) Intro</p><table><tr><td class="prov1Hdr" id="pr390-ps2-">Second heading</td></tr></table>' +
    '<table><tr><td class="prov2Txt">(2) Second body</td></tr></table>' +
    '<table><tr><td class="prov1Hdr" id="pr390-ps3-">Third heading</td></tr></table>' +
    '<table><tr><td class="prov2Txt">(3) Third body</td></tr></table><h2 id="pr391-">Next</h2></div>';
  const text = (number: string) => provisionText(localTarget(document.body, number) as Element);
  expect(text('390(2)')).toBe('(2) Second body');
  expect(text('390(3)')).toBe('(3) Third body');
  expect(text('390')).toContain('Third body');
  expect(text('390')).not.toContain('Next');
});

it('reads paragraphs directly inside a section and excludes adjacent table rows', () => {
  document.body.innerHTML =
    '<div id="legisContent"><h2 id="pr90-">Heading</h2><table><tr id="pr90-p1a-p2i-"><td>(i)</td><td>First</td></tr><tr id="pr90-p1a-p2ii-"><td>(ii)</td><td>Second</td></tr></table></div>';
  expect(sectionFromAnchor('#pr90-p1a-p2i-')).toBe('90(a)(i)');
  const target = localTarget(document.body, '90(a)(i)') as Element;
  expect(target.id).toBe('pr90-p1a-p2i-');
  expect(provisionText(target)).toBe('(i) First');
});

it('resolves a relative paragraph in its own subsection and resets the scope on the next section', () => {
  const { root, ref } = statute('Read paragraph (a) here.');
  expect(ref?.section).toBe('8(11)(a)');
  const use = root.querySelector('#use') as Element;
  root.querySelector('[name="pr8-ps11-"]')?.remove();
  const match = detectReferences('paragraph (a)', use, root, url)[0].reference;
  expect(match.target?.id).toBe('pr8-ps10-p1a-');
  use.insertAdjacentHTML('beforebegin', '<h2 id="pr9-">Next section</h2>');
  expect(detectReferences('paragraph (a)', use, root, url)[0].reference.section).toBe('9(a)');
});
