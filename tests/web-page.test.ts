// The web page in the folder "docs", which GitHub shows to everyone.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const page = readFileSync('docs/index.html', 'utf8');

test('the web page is the same editor as the installed one', () => {
  for (const part of ['assets', 'files']) {
    const here = join('docs', part), there = join('program/page', part), names = readdirSync(here).sort();
    assert.deepEqual(names, readdirSync(there).sort(), 'run "npm run program"');
    for (const n of names) assert.ok(readFileSync(join(here, n)).equals(readFileSync(join(there, n))), `${n} is not the same: run "npm run program"`);
  }
  const own = [...page.matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(own.some((f) => f.endsWith('.js')) && own.some((f) => f.endsWith('.css')));
  for (const f of [...own, 'editor.png', '.nojekyll']) assert.ok(existsSync(join('docs', f)), f);
});

test('the web page cannot send a file anywhere', () => {
  const rules = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(page)?.[1] ?? '', installed = /const RULES = "([^"]+)"/.exec(readFileSync('desktop/main.ts', 'utf8'))![1];
  assert.equal(`${rules}; frame-ancestors 'none'`, installed);
  assert.ok(!/https?:|\*/.test(rules));
  assert.ok(page.indexOf('Content-Security-Policy') < page.indexOf('<script'), 'the rules come before the program');
});

test('the address in the guide is the address of the web page', () => {
  const address = /rel="canonical" href="([^"]+)"/.exec(page)![1], guide = readFileSync('README.md', 'utf8');
  assert.ok(guide.includes(address));
  for (const [a] of guide.matchAll(/https:\/\/\w+\.github\.io[^\s)*]*/g)) assert.equal(a, address);
});
