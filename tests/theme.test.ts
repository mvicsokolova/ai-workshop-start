// The page's theme (spec/web.md, Page): the real app.js the server answers, run against a minimal browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { openDirectory } from '../src/local.ts';
import { startServer } from '../src/web/server.ts';
import { FIXTURE } from './helpers.ts';

type Listener = (event: unknown) => void;

class FakeElement {
  dataset: Record<string, string> = {};
  hidden = false;
  textContent = '';
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  #listeners: Record<string, Listener[]> = {};
  addEventListener(type: string, listener: Listener) {
    (this.#listeners[type] ??= []).push(listener);
  }
  dispatch(type: string, event: unknown = {}) {
    for (const listener of this.#listeners[type] ?? []) listener(event);
  }
  click() {
    this.dispatch('click', { target: this });
  }
}

/** A browser with the given system theme and storage; `system(theme)` switches the system setting. */
function browser(app: string, system: 'light' | 'dark', storage = new Map<string, string>()) {
  const elements = new Map<string, FakeElement>();
  const root = new FakeElement();
  const changeListeners: Listener[] = [];
  const query = {
    matches: system === 'light',
    addEventListener: (type: string, listener: Listener) => type === 'change' && changeListeners.push(listener),
  };
  const body = new FakeElement();
  const document = {
    body,
    documentElement: root,
    getElementById: (id: string) => elements.get(id) ?? elements.set(id, new FakeElement()).get(id),
    querySelector: () => null,
    addEventListener: (type: string, listener: Listener) => body.addEventListener(type, listener),
  };
  const window = { addEventListener() {}, location: { hash: '' } };
  runInNewContext(app, {
    document,
    window,
    location: window.location,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, String(value)),
    },
    matchMedia: (q: string) => {
      assert.equal(q, '(prefers-color-scheme: light)');
      return query;
    },
    fetch: () => new Promise(() => {}),
  });
  return {
    storage,
    theme: () => root.dataset.theme,
    press: () => document.getElementById('theme')!.click(),
    key: (key: string) => body.dispatch('keydown', { key, target: body, preventDefault() {} }),
    system(theme: 'light' | 'dark') {
      query.matches = theme === 'light';
      for (const listener of changeListeners) listener({ matches: query.matches });
    },
  };
}

async function servedApp(t: { after(fn: () => Promise<void>): void }) {
  const server = await startServer({ input: FIXTURE, open: openDirectory, port: 0 });
  t.after(() => server.close());
  return (await fetch(`${server.url}app.js`)).text();
}

test('theme: the first visit shows the system theme and saves nothing; a later visit follows the system again', async (t) => {
  const app = await servedApp(t);
  const first = browser(app, 'dark');
  assert.equal(first.theme(), 'dark');
  assert.equal(first.storage.size, 0);
  const later = browser(app, 'light', first.storage);
  assert.equal(later.theme(), 'light');
  assert.equal(later.storage.size, 0);
});

test('theme: while nothing is picked, the page follows the system setting live', async (t) => {
  const page = browser(await servedApp(t), 'dark');
  page.system('light');
  assert.equal(page.theme(), 'light');
  page.system('dark');
  assert.equal(page.theme(), 'dark');
  assert.equal(page.storage.size, 0);
});

test('theme: a pick (t or the theme button) is remembered and wins over the system, now and on later visits', async (t) => {
  const app = await servedApp(t);
  const page = browser(app, 'dark');
  page.press();
  assert.equal(page.theme(), 'light');
  assert.equal(page.storage.get('skill-atlas-theme'), 'light');
  page.system('dark');
  assert.equal(page.theme(), 'light');
  const later = browser(app, 'dark', page.storage);
  assert.equal(later.theme(), 'light');
  later.system('light');
  later.system('dark');
  assert.equal(later.theme(), 'light');
  later.key('t');
  assert.equal(later.theme(), 'dark');
  assert.equal(later.storage.get('skill-atlas-theme'), 'dark');
  later.system('light');
  assert.equal(later.theme(), 'dark');
});
