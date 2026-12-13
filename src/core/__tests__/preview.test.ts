import { PreviewResolver, unavailablePreview } from '../preview';
import type { Lookup, Reference } from '@/types';
const source = 'https://sso.agc.gov.sg/Act/MDA1973?WholeDoc=1';
const statute: Reference = {
  kind: 'statute',
  label: 'section 5 of the Misuse of Drugs Act 1973',
  act: 'Misuse of Drugs Act 1973',
  section: '5',
  url: source,
};
function mockFetch(handler: (lookup: Lookup) => string | Promise<string>): jest.Mock {
  const sendMessage = jest.fn(async ({ lookup }: { lookup: Lookup }) => ({
    ok: true,
    html: await handler(lookup),
    url: '',
  }));
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { runtime: { sendMessage } },
  });
  return sendMessage;
}
afterEach(() => {
  Reflect.deleteProperty(globalThis, 'chrome');
});
it.each([
  ['Competition Act 2004', 'CA2004', '3'],
  ['Road Traffic Act 1961', 'RTA1961', '2'],
  ['State Courts Act 1970', 'SCA1970', '4'],
  ['Arbitration Act 2001', 'AA2001', '21'],
])('reads current SSO section anchors for %s', async (act, slug, section) => {
  const url = `https://sso.agc.gov.sg/Act/${slug}?WholeDoc=1`;
  const send = mockFetch(
    () =>
      `<div class="actHd">${act}</div><div id="legisContent"><table><tr><td class="prov1Hdr" id="pr${section}-"><span class="noBold"></span><span>Fixture heading</span></td></tr><tr><td class="prov1Txt">Requested provision text.</td></tr><tr><td class="prov1Hdr" id="pr99-">Following provision</td></tr><tr><td class="prov1Txt">Unrelated text.</td></tr></table></div>`
  );
  const result = await new PreviewResolver().resolve(
    { kind: 'statute', label: `section ${section} of the ${act}`, act, section, url },
    source
  );
  expect(result.text).toContain('Requested provision text.');
  expect(result.text).not.toContain('Following provision');
  expect(result.url).toBe(`${url}#pr${section}-`);
  expect(send).toHaveBeenCalledTimes(1);
});
it('labels enclosing-section text when a current SSO page has no exact subsection anchor', async () => {
  mockFetch(
    () =>
      '<div id="legisContent"><table><tr><td class="prov1Hdr" id="pr5-">Duties</td></tr><tr><td class="prov1Txt">Whole-section context.</td></tr></table></div>'
  );
  const result = await new PreviewResolver().resolve({ ...statute, section: '5(9)' }, source);
  expect(result.text).toContain('Whole-section context.');
  expect(result.detail).toContain('Enclosing section context');
  expect(result.detail).toContain('no exact sub-provision anchor');
  expect(result.url).toBe(`${source}#pr5-`);
});
it('deduplicates on-demand loads in memory, labels current text and clears on disable', async () => {
  const send = mockFetch(
    () =>
      '<div id="legisContent"><table><tr><td id="pr5-he-">Trafficking</td></tr><tr><td>Provision text.</td></tr></table></div>'
  );
  const resolver = new PreviewResolver();
  const [a, b] = await Promise.all([
    resolver.resolve(statute, source),
    resolver.resolve(statute, source),
  ]);
  expect(a.text).toContain('Provision text');
  expect(a.detail).toContain('Current version');
  expect(a).toEqual(b);
  expect(send).toHaveBeenCalledTimes(1);
  resolver.clear();
  await expect(resolver.resolve(statute, source)).rejects.toThrow('Lookup dismissed');
  await new PreviewResolver().resolve(statute, source);
  expect(send).toHaveBeenCalledTimes(2);
});
it('shows literal current text with a prominent warning when a cited edition cannot be verified', async () => {
  mockFetch(
    () =>
      '<div id="legisContent"><table><tr><td id="pr5-he-">5. Heading</td></tr><tr><td>Current provision wording.</td></tr></table></div>'
  );
  const result = await new PreviewResolver().resolve(
    { ...statute, version: '2008 Rev Ed' },
    source
  );
  expect(result.text).toContain('Current provision wording.');
  expect(result.kind).toBe('Legislation · current text');
  expect(result.detail).toContain('2008 Rev Ed could not be verified');
});
it('retries failed requests, handles blocked content and never invents missing sections', async () => {
  const send = mockFetch(() => 'Access denied');
  const resolver = new PreviewResolver();
  await expect(resolver.resolve(statute, source)).rejects.toThrow('readable legislation');
  send.mockResolvedValue({ ok: false, error: 'HTTP 403' });
  await expect(new PreviewResolver().resolve(statute, source)).rejects.toThrow('HTTP 403');
  await expect(new PreviewResolver().resolve(statute, source)).rejects.toThrow('HTTP 403');
  expect(send).toHaveBeenCalledTimes(6);
});
it('checks live search candidates for the actual Act and section, not section-number prefixes', async () => {
  const send = mockFetch((lookup) => {
    if (lookup.kind === 'case-search')
      return '<a href="/gdviewer/s/2024_SGCA_12">A v B</a><a href="/gdviewer/s/2024_SGCA_13">C v D</a>';
    return `<div id="divJudgement"><div class="HN-NeutralCit">[2024] SGCA 12</div><div class="HN-CaseName">A v B</div><p>s ${lookup.kind === 'document' && lookup.url.includes('_13') ? '50' : '5(1)'} of the Misuse of Drugs Act 1973</p></div>`;
  });
  const result = await new PreviewResolver().resolve(
    { kind: 'citing', label: '5', act: 'Misuse of Drugs Act 1973', section: '5' },
    source
  );
  expect(result.links).toHaveLength(1);
  expect(result.detail).toContain('Partial live search');
  expect(send).toHaveBeenCalledTimes(3);
});
it('searches unknown instruments and refuses ambiguous matches', async () => {
  mockFetch(
    () => '<a href="/Act/OTHER2020">Other Act 2020</a><a href="/Act/OTHER2000">Other Act 2000</a>'
  );
  await expect(
    new PreviewResolver().resolve({ ...statute, url: undefined, act: 'Other Act' }, source)
  ).rejects.toThrow('unique title match');
});
it('resolves a report citation by its printed case name and previews the pinpoint paragraphs', async () => {
  const name = 'L W Infrastructure Pte Ltd v Lim Chin San Contractors Pte Ltd';
  const send = mockFetch((lookup) => {
    if (lookup.kind === 'case-search') {
      expect(lookup.phrase).toBe(name);
      return `<a href="/gdviewer/s/2013_SGHC_264">${name}</a>`;
    }
    return `<div id="divJudgement"><div class="HN-CaseName">${name}</div><div class="HN-NeutralCit">[2013] SGHC 264</div><div class="Judg-1">28 The tribunal has completed its mandate.</div><div class="Judg-1">29 It cannot reconsider the merits.</div></div>`;
  });
  const result = await new PreviewResolver().resolve(
    { kind: 'case', label: '[2014] 1 SLR 1221', caseName: name, paragraphs: ['28', '29'] },
    source
  );
  expect(result.text).toContain('28 The tribunal has completed its mandate.');
  expect(result.text).toContain('29 It cannot reconsider the merits.');
  expect(result.detail).toContain('not independently verified');
  expect(result.url).toContain('2013_SGHC_264');
  expect(send).toHaveBeenCalledTimes(2);
});
it('shows quoted statutory text from the judgment without a remote lookup', async () => {
  const send = mockFetch(() => '');
  const result = await new PreviewResolver().resolve(
    { ...statute, quote: '5.—(1) Exact quoted text.', version: '2020 Rev Ed' },
    'https://www.elitigation.sg/gd/s/2024_SGCA_12'
  );
  expect(result.text).toBe('5.—(1) Exact quoted text.');
  expect(result.kind).toContain('quoted');
  expect(send).not.toHaveBeenCalled();
});
it('reads the rendered source when the HTTP response is only a JavaScript shell', async () => {
  const send = mockFetch((lookup) =>
    lookup.kind === 'rendered'
      ? '<div id="legisContent"><table><tr><td id="pr5-he-">5. Duties</td></tr><tr><td>Browser rendered provision.</td></tr></table></div>'
      : '<div id="legisContent"></div>'
  );
  const result = await new PreviewResolver().resolve(statute, source);
  expect(result.text).toContain('Browser rendered provision.');
  expect(send).toHaveBeenCalledTimes(2);
});
it('reads the rendered source when an HTTP response contains other provisions but omits the requested one', async () => {
  const send = mockFetch((lookup) =>
    lookup.kind === 'rendered'
      ? '<div id="legisContent"><table><tr><td id="pr5-he-">5. Duties</td></tr><tr><td>Requested provision from the rendered page.</td></tr></table></div>'
      : '<div id="legisContent"><table><tr><td id="pr1-he-">1. Short title</td></tr><tr><td>Only part of the document.</td></tr></table></div>'
  );
  const result = await new PreviewResolver().resolve(statute, source);
  expect(result.text).toContain('Requested provision from the rendered page.');
  expect(send.mock.calls.map(([message]) => (message as { lookup: Lookup }).lookup.kind)).toEqual([
    'document',
    'rendered',
  ]);
});
it('asks the rendered source to wait for the requested Arbitration Act provision', async () => {
  const send = mockFetch((lookup) =>
    lookup.kind === 'rendered'
      ? '<div id="legisContent"><table><tr><td class="prov1Hdr" id="pr21-">Jurisdiction</td></tr><tr><td class="prov1Txt">Requested Arbitration Act provision.</td></tr></table></div>'
      : '<div id="legisContent"><table><tr><td class="prov1Hdr" id="pr1-">Short title</td></tr><tr><td class="prov1Txt">Initially loaded provision.</td></tr></table></div>'
  );
  const url = 'https://sso.agc.gov.sg/Act/AA2001?WholeDoc=1';
  const result = await new PreviewResolver().resolve(
    {
      kind: 'statute',
      label: 's 21(9) of the Arbitration Act 2001 (2020 Rev Ed)',
      act: 'Arbitration Act 2001',
      section: '21(9)',
      version: '2020 Rev Ed',
      url,
    },
    'https://www.elitigation.sg/gd/s/2024_SGCA_12'
  );
  expect(result.text).toContain('Requested Arbitration Act provision.');
  expect(send).toHaveBeenCalledWith({
    action: 'lookup',
    lookup: { kind: 'rendered', resource: { kind: 'document', url }, section: '21(9)' },
  });
});
it('does not reuse an incomplete rendered snapshot for a section-specific lookup', async () => {
  const send = mockFetch((lookup) => {
    if (lookup.kind !== 'rendered') return '<div id="legisContent"></div>';
    return lookup.section === '5'
      ? '<div id="legisContent"><table><tr><td id="pr5-he-">Duties</td></tr><tr><td>Requested provision.</td></tr></table></div>'
      : '<div id="legisContent"><table><tr><td id="pr1-he-">Short title</td></tr><tr><td>Incomplete rendered page.</td></tr></table></div>';
  });
  const result = await new PreviewResolver().resolve(statute, source);
  expect(result.text).toContain('Requested provision.');
  expect(send).toHaveBeenCalledTimes(3);
});
it('uses a linked section anchor when deciding whether to read the rendered source', async () => {
  const send = mockFetch((lookup) =>
    lookup.kind === 'rendered'
      ? '<div id="legisContent"><table><tr><td id="pr5-he-">5. Duties</td></tr><tr><td>Linked provision from the rendered page.</td></tr></table></div>'
      : '<div id="legisContent"><table><tr><td id="pr1-he-">1. Short title</td></tr></table></div>'
  );
  const result = await new PreviewResolver().resolve(
    { ...statute, section: undefined, url: `${source}#pr5-he-` },
    source
  );
  expect(result.text).toContain('Linked provision from the rendered page.');
  expect(result.url).toBe(`${source}#pr5-he-`);
  expect(send).toHaveBeenCalledTimes(2);
});
it('reports a retrieval failure when neither response contains the requested provision', async () => {
  const send = mockFetch(
    () =>
      '<div id="legisContent"><table><tr><td id="pr1-he-">1. Short title</td></tr><tr><td>Other provision text.</td></tr></table></div>'
  );
  await expect(new PreviewResolver().resolve(statute, source)).rejects.toThrow(
    'The requested provision could not be located in the retrieved SSO page.'
  );
  expect(send).toHaveBeenCalledTimes(2);
});
it('uses the edition date explicitly linked from the official timeline', async () => {
  mockFetch((lookup) => {
    const historical = lookup.kind === 'document' && lookup.url.includes('RevDate=20211231');
    return `<ul><li><a href="?RevDate=20211231&WholeDoc=1">31 Dec 2021 · 2020 RevEd</a></li></ul><div id="legisContent"><table><tr><td id="pr5-he-">5. Duties</td></tr><tr><td>${historical ? 'Historical text.' : 'Current text.'}</td></tr></table></div>`;
  });
  const result = await new PreviewResolver().resolve(
    { ...statute, version: '2020 Rev Ed' },
    source
  );
  expect(result.text).toContain('Historical text.');
  expect(result.url).toContain('RevDate=20211231');
});
it('checks the cited edition before retrying an incomplete current document', async () => {
  const send = mockFetch((lookup) => {
    if (lookup.kind === 'rendered') throw new Error('Rendered current page unavailable');
    if (lookup.kind === 'document' && lookup.url.includes('RevDate=20211231'))
      return '<div id="legisContent"><table><tr><td id="pr5-he-">5. Duties</td></tr><tr><td>Historical provision text.</td></tr></table></div>';
    return '<ul><li><a href="?RevDate=20211231&WholeDoc=1">31 Dec 2021 · 2020 RevEd</a></li></ul><div id="legisContent"><table><tr><td id="pr1-he-">1. Short title</td></tr></table></div>';
  });
  const result = await new PreviewResolver().resolve(
    { ...statute, version: '2020 Rev Ed' },
    source
  );
  expect(result.text).toContain('Historical provision text.');
  expect(result.url).toContain('RevDate=20211231');
  expect(send).toHaveBeenCalledTimes(2);
});

it('checks the year and declared aliases when verifying citing judgments', async () => {
  const references = [
    's 5 of the Arbitration Act 1996.',
    'Arbitration Act 1996 (c 23) (“the English Act”). Section 5 of the English Act.',
    'Arbitration Act 2001 (“AA”). Section 5(2) of the AA.',
    's 5 of the Arbitration Act.',
    's 5 of the Arbitration Act 2001.',
  ];
  mockFetch((lookup) => {
    if (lookup.kind === 'case-search')
      return references
        .map((_, i) => '<a href="/gd/s/2024_SGCA_' + i + '">Case ' + i + '</a>')
        .join('');
    if (lookup.kind !== 'document') throw Error('Expected a judgment');
    const index = Number(lookup.url.split('_').pop());
    return '<div id="divJudgement"><p>' + references[index] + '</p></div>';
  });
  const result = await new PreviewResolver().resolve(
    { kind: 'citing', label: '5', act: 'Arbitration Act 2001', section: '5' },
    source
  );
  expect(result.links?.map((link) => link.url.split('_').pop())).toEqual(['2', '3', '4']);
});
it('does not throw when an invalid search has no usable fallback link', () => {
  expect(
    unavailablePreview(
      { kind: 'statute', label: 's 5', act: 'x'.repeat(500) },
      Error('Unable to search')
    )
  ).toMatchObject({ kind: 'Preview unavailable', text: 'Unable to search', url: undefined });
});

it('retains an explicit revision and named subsection when loading a linked provision', async () => {
  const historical = source + '&RevDate=19991231#pr5-ps2-';
  const send = mockFetch(
    () =>
      '<div id="legisContent"><h2 id="pr5-he-">Heading</h2>' +
      '<p>(1) Earlier text</p><a name="pr5-ps2-"></a><p>(2) Dated wording</p>' +
      '<a name="pr5-ps3-"></a><p>(3) Other text</p></div>'
  );
  const preview = await new PreviewResolver().resolve(
    { kind: 'statute', label: 'original provision', url: historical },
    source
  );
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({
    action: 'lookup',
    lookup: { kind: 'document', url: historical },
  });
  expect(preview).toMatchObject({ url: historical, text: '(2) Dated wording' });
  expect(preview.detail).toContain('19991231');
});

it('makes the limit explicit when only the first of two cited sections is shown', async () => {
  mockFetch(
    () =>
      '<div id="legisContent"><h2 id="pr5-he-">First section</h2><p>First text</p><h2 id="pr6-he-">Second section</h2><p>Second text</p></div>'
  );
  const preview = await new PreviewResolver().resolve({ ...statute, sectionEnd: '6' }, source);
  expect(preview.text).toContain('First text');
  expect(preview.text).not.toContain('Second text');
  expect(preview.detail).toMatch(/section 5 only/i);
});

it('requires the printed year when searching for an unknown Act', async () => {
  mockFetch(() => '<a href="/Act/Other2000">Other Act 2000</a>');
  await expect(
    new PreviewResolver().resolve({ ...statute, url: undefined, act: 'Other Act 1999' }, source)
  ).rejects.toThrow('unique title match');
});
