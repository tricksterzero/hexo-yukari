'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { format: formatLog } = require('util');

const day = (n) => Date.UTC(2026, 0, n);

// Hexo の代わりのオブジェクトで index.js を読み込み、生成の前のフィルターを実行する
const generate = async (posts) => {
  const filters = {};
  const warnings = [];
  global.hexo = {
    base_dir: __dirname,
    config: { url: 'https://example.jp', root: '/', yukari: undefined },
    log: { info() {}, warn: (...a) => warnings.push(formatLog(...a)) },
    locals: { get: () => ({ toArray: () => posts }) },
    route: { format: (path) => path.replace(/^\/+/, '').replace(/\/$/, '/index.html') },
    extend: { filter: { register: (name, fn) => { filters[name] = fn; } } },
  };
  const file = require.resolve('../index.js');
  delete require.cache[file];
  require(file);
  await filters.before_generate();
  delete global.hexo;
  const relatedOf = (id) => filters.template_locals({ page: { __post: true, _id: id } }).page.related_posts;
  return { relatedOf, warnings };
};

const post = (id, path, n, content) => ({
  _id: id, path, slug: id, source: `_posts/${id}.md`, title: `セイント${n}`, date: day(n), _content: content,
});

test('URL が重複しなければ、警告せずに関連記事を出す', async () => {
  const { relatedOf, warnings } = await generate([post('a', 'a/', 1, 'セイント 装備'), post('b', 'b/', 2, 'セイント 装備'), post('c', 'c/', 3, '札幌 カレー')]);
  assert.deepEqual(relatedOf('a'), ['b/']);
  assert.deepEqual(relatedOf('b'), ['a/']);
  assert.deepEqual(warnings, []);
});

test('同じ URL の記事があっても、自分自身や同じ URL を2回出さず、警告する', async () => {
  const { relatedOf, warnings } = await generate([
    post('b', 'same/', 2, 'セイント 装備'),
    post('a', '/same/', 1, 'セイント 装備'),
    post('c', 'c/', 3, 'セイント 装備'),
    post('d', 'd/', 4, '札幌 カレー'),
  ]);
  for (const id of ['a', 'b']) assert.deepEqual(relatedOf(id), ['c/']);
  assert.deepEqual(relatedOf('c'), ['/same/']);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /same\/index\.html.*_posts\/b\.md.*_posts\/a\.md/);
});

test('同じ URL の記事のどれへのリンクでも、リンク済みとして候補から外す', async () => {
  for (const link of ['{% post_link a %}', '{% post_link b %}', '[same](/same/)']) {
    const { relatedOf } = await generate([
      post('a', '/same/', 1, 'セイント 装備'),
      post('b', 'same/', 2, 'セイント 装備'),
      post('c', 'c/', 3, `セイント 装備 ${link}`),
      post('e', 'e/', 4, 'セイント 装備 支援'),
      { ...post('d', 'd/', 5, '札幌 カレー'), title: 'カレー' }, // すべての記事に出る語は重みが0になるので、語を共有しない記事を混ぜる
    ]);
    assert.deepEqual(relatedOf('c'), ['e/'], link);
  }
});
