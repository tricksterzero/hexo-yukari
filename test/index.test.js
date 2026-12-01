'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { format: formatLog } = require('util');
const { DIM } = require('../lib/embed');

const day = (n) => Date.UTC(2026, 0, n);

// Hexo の代わりのオブジェクトで index.js を読み込む。run は、渡した記事で生成の前のフィルターを実行する。
// run を続けて呼ぶと、hexo server のように同じ Hexo で生成を繰り返す
const loadPlugin = ({ yukari, baseDir = __dirname } = {}) => {
  const filters = {};
  const warnings = [];
  const infos = [];
  let posts = [];
  const hexo = {
    base_dir: baseDir,
    config: { url: 'https://example.jp', root: '/', yukari },
    log: { info: (...a) => infos.push(formatLog(...a)), warn: (...a) => warnings.push(formatLog(...a)) },
    locals: { get: () => ({ toArray: () => posts }) },
    route: { format: (path) => path.replace(/^\/+/, '').replace(/\/$/, '/index.html') },
    extend: { filter: { register: (name, fn) => { filters[name] = fn; } } },
  };
  const file = require.resolve('../index.js');
  delete require.cache[file];
  global.hexo = hexo; // index.js は、読み込むときにも生成のときにもグローバルの hexo を使う
  try {
    require(file);
  } finally {
    delete global.hexo;
  }
  const run = async (current) => {
    posts = current;
    global.hexo = hexo;
    try {
      await filters.before_generate();
    } finally {
      delete global.hexo;
    }
  };
  const relatedOf = (id) => filters.template_locals({ page: { __post: true, _id: id } }).page.related_posts;
  return { run, relatedOf, warnings, infos };
};

// 1回だけ生成する
const generate = async (posts, options) => {
  const plugin = loadPlugin(options);
  try {
    await plugin.run(posts);
  } catch (err) {
    err.warnings = plugin.warnings; // 例外のときも、それまでに出した警告を確かめられるようにする
    throw err;
  }
  return plugin;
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

// Transformers.js の代わりの偽のモジュールを置いたサイト。護石・狩猟笛の記事と、それ以外の記事の2方向のベクトルを返す。
// モデルを読み込んだ回数を loads に残す
const fakeSite = ({ broken = false } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukari-index-'));
  const pkg = path.join(dir, 'node_modules', '@huggingface', 'transformers');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"@huggingface/transformers","main":"index.js"}');
  fs.writeFileSync(path.join(pkg, 'index.js'), `
    exports.env = {};
    exports.loads = 0;
    exports.AutoTokenizer = { from_pretrained: async () => (text) => text };
    exports.AutoModel = {
      from_pretrained: async () => {
        exports.loads++;
        return async (text) => {
          if (${broken}) throw new Error('device lost');
          const data = new Float32Array(${DIM});
          data[/護石|狩猟笛/.test(text) ? 0 : 1] = 1;
          return { last_hidden_state: { dims: [1, 1, ${DIM}], data } };
        };
      },
    };
  `);
  return dir;
};

// 語は重ならないが、意味ベクトルでは2組に分かれる記事
const meaning = ['護石', '狩猟笛', '眼鏡', '視力'].map((title, i) => ({ ...post(`m${i}`, `m${i}/`, i + 1, title), title }));
const EMBEDDING = { count: 1, embedding: true };
const COMBINE = { count: 1, embedding: { enable: true, combine: true } };

test('意味ベクトルを使うと、語を共有しない記事も関連記事にする', async () => {
  for (const [yukari, signal] of [[EMBEDDING, 'embedding'], [COMBINE, 'both']]) {
    const dir = fakeSite();
    const { relatedOf, warnings, infos } = await generate(meaning, { yukari, baseDir: dir });
    assert.deepEqual(relatedOf('m0'), ['m1/'], signal);
    assert.deepEqual(relatedOf('m3'), ['m2/'], signal);
    assert.deepEqual(warnings, []);
    assert.match(infos.at(-1), new RegExp(`^yukari: 4 posts, 0 without related posts, signal ${signal}, `));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Transformers.js が無いか、意味ベクトルの計算に失敗したら、警告して本文の語で判定する', async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'yukari-index-'));
  for (const [dir, warning] of [[empty, /^yukari: @huggingface\/transformers を読み込めない/], [fakeSite({ broken: true }), /^yukari: 意味ベクトルを使えないため、本文の語で判定します\(device lost\)$/]]) {
    for (const yukari of [EMBEDDING, COMBINE]) {
      const { relatedOf, warnings, infos } = await generate(meaning, { yukari, baseDir: dir });
      assert.deepEqual(relatedOf('m0'), []);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], warning);
      assert.match(infos.at(-1), /^yukari: 4 posts, 4 without related posts, signal text, /);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('生成を繰り返しても、モデルは1回だけ読み込み、増えた記事だけを計算する', async () => {
  const dir = fakeSite();
  const { run, warnings, infos } = loadPlugin({ yukari: EMBEDDING, baseDir: dir });
  await run(meaning.slice(0, 3));
  await run(meaning);
  const embedded = infos.filter((info) => info.includes('embedded'));
  assert.equal(embedded.length, 2);
  assert.match(embedded[0], /^yukari: 3 posts embedded on cpu, /);
  assert.match(embedded[1], /^yukari: 1 posts embedded on cpu, /);
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  assert.equal(fake.loads, 1);
  assert.deepEqual(warnings, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Transformers.js が無いサイトで生成を繰り返しても、警告は1回だけ出す', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukari-index-'));
  const { run, warnings } = loadPlugin({ yukari: EMBEDDING, baseDir: dir });
  await run(meaning);
  await run(meaning);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^yukari: @huggingface\/transformers を読み込めない/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ベクトルのキャッシュを保存できなくても、意味ベクトルで判定する', async () => {
  for (const [yukari, signal] of [[EMBEDDING, 'embedding'], [COMBINE, 'both']]) {
    const dir = fakeSite();
    fs.writeFileSync(path.join(dir, '.yukari-cache'), ''); // ファイルがあると、キャッシュのフォルダを作れない
    const { relatedOf, warnings, infos } = await generate(meaning, { yukari, baseDir: dir });
    assert.deepEqual(relatedOf('m0'), ['m1/'], signal);
    assert.match(warnings.at(-1), /を保存できないため、保存せずに続けます/);
    assert.match(infos.at(-1), new RegExp(`^yukari: 4 posts, 0 without related posts, signal ${signal}, `));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('記事が無ければ、意味ベクトルを計算しない', async () => {
  const { warnings, infos } = await generate([], { yukari: EMBEDDING });
  assert.deepEqual(warnings, []);
  assert.match(infos.at(-1), /^yukari: 0 posts, 0 without related posts, signal text, /);
});

test('relate() の例外は、意味ベクトルの失敗として扱わず、どの信号でもそのまま伝える', async (t) => {
  const relateModule = require('../lib/relate');
  const original = relateModule.relate;
  t.after(() => { relateModule.relate = original; });
  relateModule.relate = () => { throw new Error('bug in relate'); };
  for (const yukari of [{ count: 1 }, EMBEDDING, COMBINE]) {
    const dir = fakeSite();
    await assert.rejects(generate(meaning, { yukari, baseDir: dir }), (err) => {
      assert.equal(err.message, 'bug in relate');
      assert.deepEqual(err.warnings, [], JSON.stringify(yukari));
      return true;
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
