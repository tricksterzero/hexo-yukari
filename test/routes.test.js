'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { groupByRoute } = require('../lib/routes');

const day = (n) => Date.UTC(2026, 0, n);
// Hexo の route.format と同じく、先頭のスラッシュを外し、末尾のスラッシュには index.html を足す
const format = (path) => {
  const trimmed = path.replace(/^\/+/, '');
  return !trimmed || trimmed.endsWith('/') ? `${trimmed}index.html` : trimmed;
};
const post = (source, path, n) => ({ _id: source, source, path, date: day(n) });
const summary = (groups) => groups.map((g) => [g.route, g.primary.source, g.posts.map((p) => p.source)]);

test('URL が違う記事は、渡した順に1件ずつの組になる', () => {
  const posts = [post('b.md', 'b/', 2), post('a.md', 'a/', 1)];
  assert.deepEqual(summary(groupByRoute(posts, format)), [
    ['b/index.html', 'b.md', ['b.md']],
    ['a/index.html', 'a.md', ['a.md']],
  ]);
  assert.deepEqual(groupByRoute([], format), []);
});

test('同じ URL になる記事は1組にまとめ、日付の古い記事を代表にする', () => {
  const posts = [post('new.md', 'same/', 2), post('other.md', 'other/', 3), post('old.md', 'same/', 1)];
  assert.deepEqual(summary(groupByRoute(posts, format)), [
    ['same/index.html', 'old.md', ['new.md', 'old.md']],
    ['other/index.html', 'other.md', ['other.md']],
  ]);
});

test('先頭のスラッシュや index.html の有無が違っても、同じ URL なら1組にまとめる', () => {
  const posts = [post('a.md', '/same/', 1), post('b.md', 'same/', 2), post('c.md', 'same/index.html', 3)];
  assert.deepEqual(summary(groupByRoute(posts, format)), [['same/index.html', 'a.md', ['a.md', 'b.md', 'c.md']]]);
});

test('日付も同じなら source の順で代表を決め、渡す順序に左右されない', () => {
  const posts = [post('b.md', 'same/', 1), post('a.md', 'same/', 1), post('c.md', 'same/', 1)];
  for (const input of [posts, [...posts].reverse()]) assert.equal(groupByRoute(input, format)[0].primary.source, 'a.md');
});
