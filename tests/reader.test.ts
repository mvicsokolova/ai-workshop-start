// The reader after a rescan or a scan (spec/web.md, Page): the real page and app.js in jsdom, against the server.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { openGitHub } from '../src/core/github.ts';
import { replay, type Recording } from '../src/core/replay.ts';
import { startServer } from '../src/web/server.ts';

/** GitHub's answers for `o/<name>` at `commit`, with one SKILL.md per entry of `skills`: name → body. */
function repository(name: string, commit: string, skills: Record<string, string>): Recording {
  const raw = `https://raw.githubusercontent.com/o/${name}/${commit}/`;
  const recording: Recording = {
    [`https://api.github.com/repos/o/${name}`]: { status: 200, body: { full_name: `o/${name}`, default_branch: 'main' } },
    [`https://api.github.com/repos/o/${name}/commits/main`]: { status: 200, body: { sha: commit } },
    [`https://api.github.com/repos/o/${name}/git/trees/${commit}?recursive=1`]: {
      status: 200,
      body: {
        truncated: false,
        tree: Object.keys(skills).map((skill) => ({ path: `.claude/skills/${skill}/SKILL.md`, mode: '100644', type: 'blob', sha: skill })),
      },
    },
  };
  for (const [skill, body] of Object.entries(skills)) {
    recording[`${raw}.claude/skills/${skill}/SKILL.md`] = {
      status: 200,
      body: `---\nname: ${skill}\ndescription: The ${skill} skill.\n---\n# ${skill}\n\n${body}\n`,
    };
  }
  return recording;
}

/** A server for o/repo whose GitHub answers can change: `github.answers = …`. */
async function serve(t: { after(fn: () => unknown): void }, answers: Recording) {
  const github = { answers };
  const server = await startServer({
    input: 'github.com/o/repo',
    open: (input) => openGitHub(input, { fetch: (url, init) => replay(github.answers)(url, init), token: 'test', everyFile: true }),
    port: 0,
  });
  t.after(() => server.close());
  return { server, github };
}

/** The real page and app.js in jsdom, at the given hash. */
async function openPage(t: { after(fn: () => unknown): void }, url: string, hash: string) {
  const html = await (await fetch(url)).text();
  const app = await (await fetch(`${url}app.js`)).text();
  const dom = new JSDOM(html.replace(/<script[^>]*><\/script>/g, ''), { url: `${url}${hash}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const window = dom.window as unknown as Window & typeof globalThis & { eval(code: string): unknown };
  t.after(() => window.close());
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => fetch(new URL(String(input), url), init);
  window.matchMedia = () => ({ matches: false, addEventListener() {} }) as unknown as MediaQueryList;
  // jsdom has no CSS.escape, which the page uses when the reader closes.
  (window as unknown as { CSS: unknown }).CSS = { escape: (value: string) => value.replace(/["\\]/g, '\\$&') };
  window.eval(app);
  const $ = (id: string) => window.document.getElementById(id) as HTMLElement;
  const reader = () => ({
    open: !$('detail').hidden,
    body: $('markdown').textContent ?? '',
    link: $('detail-actions').querySelector('a')?.getAttribute('href') ?? '',
    copy: ($('detail-actions').querySelector('[data-copy-label="Link"]') as HTMLElement | null)?.dataset.copy ?? '',
  });
  const until = async (what: () => boolean) => {
    for (let i = 0; i < 300 && !what(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(what(), 'the page did not get there');
  };
  await until(() => reader().open);
  return { window, $, reader, until };
}

const link = (repo: string, commit: string, skill = 'hello') => `https://github.com/o/${repo}/blob/${commit}/.claude/skills/${skill}/SKILL.md`;

test('the page: a rescan shows the open skill from the new catalog: body and links at the new commit', async (t) => {
  const { server, github } = await serve(t, repository('repo', 'aaaaaaa1', { hello: 'OLD body' }));
  const page = await openPage(t, server.url, '#/?skill=hello');
  assert.match(page.reader().body, /OLD body/);
  assert.equal(page.reader().link, link('repo', 'aaaaaaa1'));

  github.answers = repository('repo', 'bbbbbbb2', { hello: 'NEW body' });
  page.$('rescan').click();
  await page.until(() => page.$('toast').textContent === 'Updated to bbbbbbb');
  const after = page.reader();
  assert.ok(after.open);
  assert.match(after.body, /NEW body/);
  assert.doesNotMatch(after.body, /OLD body/);
  assert.equal(after.link, link('repo', 'bbbbbbb2'));
  assert.equal(after.copy, link('repo', 'bbbbbbb2'));
});

test('the page: a rescan closes the reader when the open skill is gone', async (t) => {
  const { server, github } = await serve(t, repository('repo', 'aaaaaaa1', { hello: 'OLD body', other: 'Other body' }));
  const page = await openPage(t, server.url, '#/?skill=hello');

  github.answers = repository('repo', 'bbbbbbb2', { other: 'Other body' });
  page.$('rescan').click();
  await page.until(() => page.$('toast').textContent === 'Updated to bbbbbbb');
  await page.until(() => !page.reader().open);
});

test('the page: switching to another repository with a skill of the same key shows that repository\'s skill', async (t) => {
  const { server } = await serve(t, {
    ...repository('repo', 'aaaaaaa1', { hello: 'Body of repo' }),
    ...repository('fork', 'ccccccc3', { hello: 'Body of fork' }),
  });
  const page = await openPage(t, server.url, '#/?repo=o/repo&skill=hello');
  assert.match(page.reader().body, /Body of repo/);

  // A link (or Back/forward) to the same skill in another repository: that repository is scanned.
  page.window.location.hash = '#/?repo=o/fork&skill=hello';
  await page.until(() => page.reader().link === link('fork', 'ccccccc3'));
  assert.match(page.reader().body, /Body of fork/);
  assert.doesNotMatch(page.reader().body, /Body of repo/);
  assert.equal(page.reader().copy, link('fork', 'ccccccc3'));
});
