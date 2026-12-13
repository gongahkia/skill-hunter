import { HoverCard } from '../card';
import { Annotations } from '../annotations';
let card: HoverCard;
let shadow: ShadowRoot;
const source = 'https://sso.agc.gov.sg/Act/Synthetic';
beforeEach(() => {
  document.body.innerHTML =
    '<div id="legisContent"><table><tr><td id="pr2-he-">Interpretation</td></tr><tr><td>Definition text</td></tr><tr><td><p>See section 2 and s 5 of the Misuse of Drugs Act 1973.</p></td></tr></table><a href="#pr2-he-">section 2</a></div>';
  const attach = Reflect.get(Element.prototype, 'attachShadow') as (
    this: Element,
    init: ShadowRootInit
  ) => ShadowRoot;
  jest.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init) {
    shadow = attach.call(this, init);
    return shadow;
  });
  const annotations = new Annotations(
    document.getElementById('legisContent') as HTMLElement,
    source
  );
  annotations.scan();
  card = new HoverCard(annotations, source);
});
afterEach(() => {
  card.destroy();
  jest.restoreAllMocks();
  Reflect.deleteProperty(globalThis, 'chrome');
});
it('opens a local preview by keyboard and Escape returns focus without reopening', async () => {
  const trigger = document.querySelector('p [data-skill-hunter-reference]') as HTMLElement;
  trigger.focus();
  await Promise.resolve();
  await Promise.resolve();
  const panel = shadow.querySelector('.card') as HTMLElement;
  expect(panel.hidden).toBe(false);
  expect(panel.textContent).toContain('Definition text');
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  const close = shadow.querySelector('button') as HTMLButtonElement;
  expect(shadow.activeElement).toBe(close);
  close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await Promise.resolve();
  expect(panel.hidden).toBe(true);
  expect(document.activeElement).toBe(trigger);
});
it('leaves native link clicks unchanged', () => {
  const trigger = document.querySelector('a [data-skill-hunter-reference]') as HTMLElement;
  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  trigger.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(false);
});
it('does not reopen after a pending remote response arrives following dismissal', async () => {
  let finish: (value: unknown) => void = () => undefined;
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        sendMessage: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      },
    },
  });
  const trigger = Array.from(
    document.querySelectorAll<HTMLElement>('p [data-skill-hunter-reference]')
  ).find((el) => el.textContent?.includes('Misuse')) as HTMLElement;
  trigger.focus();
  card.hide();
  finish({
    ok: true,
    html: '<div id="legisContent"><table><tr><td id="pr5-he-">5. Heading</td></tr><tr><td>Remote text</td></tr></table></div>',
  });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect((shadow.querySelector('.card') as HTMLElement).hidden).toBe(true);
});

it('opens on a native link focus and returns to the original link without intercepting Enter', async () => {
  const link = document.querySelector('a') as HTMLAnchorElement;
  link.focus();
  await Promise.resolve();
  expect((shadow.querySelector('.card') as HTMLElement).hidden).toBe(false);
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  link.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(false);
  link.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  const close = shadow.querySelector('button') as HTMLButtonElement;
  expect(shadow.activeElement).toBe(close);
  close.click();
  expect(document.activeElement).toBe(link);
  expect((shadow.querySelector('.card') as HTMLElement).hidden).toBe(true);
});

it('cancels a pending hover on Escape and still opens on subsequent pointer entry', async () => {
  jest.useFakeTimers();
  try {
    const trigger = document.querySelector('p [data-skill-hunter-reference]') as HTMLElement;
    const enter = () => trigger.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    const panel = shadow.querySelector('.card') as HTMLElement;
    enter();
    await jest.advanceTimersByTimeAsync(100);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await jest.advanceTimersByTimeAsync(300);
    expect(panel.hidden).toBe(true);
    enter();
    await jest.advanceTimersByTimeAsync(260);
    expect(panel.hidden).toBe(false);
    trigger.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
    await jest.advanceTimersByTimeAsync(250);
    expect(panel.hidden).toBe(true);
  } finally {
    jest.useRealTimers();
  }
});
it('closes an outstanding preview when the active trigger is removed', async () => {
  const trigger = document.querySelector('p [data-skill-hunter-reference]') as HTMLElement;
  trigger.focus();
  trigger.remove();
  await Promise.resolve();
  expect((shadow.querySelector('.card') as HTMLElement).hidden).toBe(true);
});

it('keeps a keyboard preview visible while the browser scrolls its trigger into view', async () => {
  const trigger = document.querySelector('p [data-skill-hunter-reference]') as HTMLElement;
  trigger.focus();
  await Promise.resolve();
  const panel = shadow.querySelector('.card') as HTMLElement;
  document.dispatchEvent(new Event('scroll'));
  expect(panel.hidden).toBe(false);
  window.dispatchEvent(new Event('resize'));
  expect(panel.hidden).toBe(false);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(panel.hidden).toBe(true);
});

it('dismisses a mouse preview without moving keyboard focus to the hovered link', async () => {
  jest.useFakeTimers();
  try {
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    const link = document.querySelector('a') as HTMLAnchorElement;
    const panel = shadow.querySelector('.card') as HTMLElement;
    link.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    await jest.advanceTimersByTimeAsync(260);
    expect(panel.hidden).toBe(false);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    expect(panel.hidden).toBe(true);
    expect(document.activeElement === input).toBe(true);
    link.focus();
    await Promise.resolve();
    expect(panel.hidden).toBe(false);
  } finally {
    jest.useRealTimers();
  }
});
