'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { format } = require('util');
const { createEmbedder, embeddingText, EmbeddingCache, DIM } = require('../lib/embed');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'yukari-'));
const silent = { info() {}, warn() {} };
// 長さ DIM の、k 番目だけが1のベクトル
const unit = (k) => Array.from({ length: DIM }, (_, i) => (i === k ? 1 : 0));

test('意味ベクトルに渡す文章は、タイトルと、リンクを文字にしてコードを除いた本文', () => {
  assert.equal(embeddingText('題名', '本文の[リンク](/a.html)と`code`\n\n次の段落'), '題名\n本文のリンクと 次の段落');
});

test('キャッシュは文章が同じなら同じベクトルを返し、保存時に渡さなかったものは捨てる', () => {
  const dir = tmp();
  const file = path.join(dir, 'embeddings.json');
  const a = new EmbeddingCache(file);
  a.set('記事A', unit(0));
  a.set('記事B', unit(1));
  a.save(['記事A', '記事B']);

  const b = new EmbeddingCache(file);
  assert.deepEqual(b.get('記事A'), unit(0));
  assert.equal(b.get('記事C'), undefined);
  b.save(['記事A', '記事C']);

  const c = new EmbeddingCache(file);
  assert.deepEqual(c.get('記事A'), unit(0));
  assert.equal(c.get('記事B'), undefined);
  // 一時ファイルは置き換えたあとに残らない
  assert.deepEqual(fs.readdirSync(dir), ['embeddings.json']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('壊れたキャッシュは空として扱う', () => {
  const dir = tmp();
  const file = path.join(dir, 'embeddings.json');
  fs.writeFileSync(file, '{broken');
  assert.equal(new EmbeddingCache(file).get('記事A'), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('キャッシュが無いときと VERSION が違うときは、警告せずに空から始める', () => {
  const dir = tmp();
  const file = path.join(dir, 'embeddings.json');
  const warnings = [];
  const warn = (...a) => warnings.push(format(...a));
  assert.equal(new EmbeddingCache(file, warn).get('記事A'), undefined);
  fs.writeFileSync(file, JSON.stringify({ version: 'old', entries: {} }));
  assert.equal(new EmbeddingCache(file, warn).get('記事A'), undefined);
  assert.deepEqual(warnings, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('キャッシュのファイルを読めないか、中身が壊れていれば、警告して空から始める', () => {
  const dir = tmp();
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{broken');
  const nullFile = path.join(dir, 'null.json');
  fs.writeFileSync(nullFile, 'null');
  const directory = path.join(dir, 'directory.json');
  fs.mkdirSync(directory); // フォルダは読めない
  for (const [file, reason] of [[broken, /JSON/], [nullFile, /null/], [directory, /^EISDIR$/]]) {
    const warnings = [];
    const cache = new EmbeddingCache(file, (...a) => warnings.push(a));
    assert.equal(cache.get('記事A'), undefined);
    assert.equal(warnings.length, 1, file);
    const [message, name, detail] = warnings[0];
    assert.equal(message, 'yukari: ベクトルのキャッシュ %s を読み込めないため、すべて計算し直します(%s)');
    assert.equal(name, file);
    assert.match(detail, reason);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('形の正しくないベクトルは、キャッシュに無いものとして扱う', () => {
  const dir = tmp();
  const file = path.join(dir, 'embeddings.json');
  const a = new EmbeddingCache(file);
  a.set('オブジェクト', {});
  a.set('短い', [1, 0]);
  a.set('文字列入り', [...unit(0).slice(1), 'x']);
  a.set('正しい', unit(2));
  a.save(['オブジェクト', '短い', '文字列入り', '正しい']);
  const b = new EmbeddingCache(file);
  for (const text of ['オブジェクト', '短い', '文字列入り']) assert.equal(b.get(text), undefined);
  assert.deepEqual(b.get('正しい'), unit(2));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('get や set をした文章でも、save に渡さなければ捨てる。渡せば、get をしていなくても残す', () => {
  const dir = tmp();
  const file = path.join(dir, 'embeddings.json');
  const a = new EmbeddingCache(file);
  a.set('記事A', unit(0));
  a.set('記事B', unit(1));
  a.save(['記事A', '記事B']);

  const b = new EmbeddingCache(file);
  b.get('記事B');
  b.set('記事C', unit(2));
  b.save(['記事A']);
  const c = new EmbeddingCache(file);
  assert.deepEqual(c.get('記事A'), unit(0));
  for (const text of ['記事B', '記事C']) assert.equal(c.get(text), undefined);

  c.save([]);
  assert.equal(new EmbeddingCache(file).get('記事A'), undefined);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('save に配列以外を渡すと例外を投げ、キャッシュを変えない', () => {
  const dir = tmp();
  const file = path.join(dir, 'embeddings.json');
  const a = new EmbeddingCache(file);
  a.set('記事A', unit(0));
  for (const texts of [undefined, null, '記事A', new Set(['記事A'])]) assert.throws(() => a.save(texts), /texts must be an array/);
  assert.deepEqual(a.get('記事A'), unit(0));
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('保存に失敗したら例外を投げ、一時ファイルを残さない。ベクトルは残し、次の save で保存する', () => {
  const dir = tmp();
  const file = path.join(dir, 'embeddings.json');
  const a = new EmbeddingCache(file);
  a.set('記事A', unit(0));
  fs.mkdirSync(file); // フォルダがあると、ファイルを置き換えられない
  assert.throws(() => a.save(['記事A']), (err) => err.syscall === 'rename');
  assert.deepEqual(fs.readdirSync(dir), ['embeddings.json']);
  assert.deepEqual(a.get('記事A'), unit(0));

  fs.rmdirSync(file);
  a.save(['記事A']);
  assert.deepEqual(new EmbeddingCache(file).get('記事A'), unit(0));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('@huggingface/transformers が入っていなければ、使えないことを返す', () => {
  const dir = tmp();
  const warnings = [];
  const embedder = createEmbedder({ baseDir: dir, cacheDir: path.join(dir, '.yukari-cache'), log: { ...silent, warn: (...a) => warnings.push(a) } });
  assert.equal(embedder.available, false);
  assert.equal(warnings.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

// サイトに、Transformers.js の代わりの偽のモジュールを置く。cpu 以外の device では、読み込みは成功するが計算で失敗する。
// cpuBroken を true にすると、cpu でも計算で失敗する。loadBroken に入れた device では、読み込みで失敗する。
// cpu 以外の device は、healthyRuns の回数だけ計算に成功してから失敗する。計算に成功した device と文章を runs に残す。
// モデルの出力は、長さが dim で、先頭から values を並べ、残りを0にしたもの
const fakeSite = () => {
  const dir = tmp();
  const pkg = path.join(dir, 'node_modules', '@huggingface', 'transformers');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"name":"@huggingface/transformers","main":"index.js"}');
  fs.writeFileSync(path.join(pkg, 'index.js'), `
    exports.env = {};
    exports.loads = [];
    exports.cpuBroken = false;
    exports.loadBroken = [];
    exports.healthyRuns = 0;
    exports.runs = [];
    exports.values = [1];
    exports.dim = ${DIM};
    exports.AutoTokenizer = { from_pretrained: async () => (text) => ({ text }) };
    exports.AutoModel = {
      from_pretrained: async (name, { device }) => {
        exports.loads.push(device);
        if (exports.loadBroken.includes(device)) throw new Error('no adapter\\nsecond line');
        return async ({ text }) => {
          if (device === 'cpu' ? exports.cpuBroken : exports.healthyRuns-- <= 0) throw new Error('device lost');
          exports.runs.push([device, text]);
          const data = new Float32Array(exports.dim);
          data.set(exports.values);
          return { last_hidden_state: { dims: [1, 1, exports.dim], data } };
        };
      },
    };
  `);
  return dir;
};

test('ベクトルは長さを1にして、小数点以下5桁に丸める', async () => {
  const dir = fakeSite();
  const embedder = createEmbedder({ baseDir: dir, cacheDir: path.join(dir, '.yukari-cache'), log: silent });
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  fake.values = [1, 2, -2]; // 長さは3
  const [vector] = await embedder.embed(['記事A']);
  assert.deepEqual(vector.slice(0, 4), [0.33333, 0.66667, -0.66667, 0]);
  assert.equal(vector.length, DIM);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('計算したベクトルの形が正しくなければ、理由を書いた例外を投げ、キャッシュに入れない', async () => {
  const nonFinite = 'unexpected embedding (non-finite value)';
  const cases = [
    [{ dim: DIM - 1 }, `unexpected embedding (length ${DIM - 1}, expected ${DIM})`],
    [{ dim: DIM + 1 }, `unexpected embedding (length ${DIM + 1}, expected ${DIM})`],
    [{ values: [NaN] }, nonFinite],
    [{ values: [Infinity] }, nonFinite],
    [{ values: [0] }, nonFinite], // すべて0だと長さを1にできない
  ];
  for (const [output, message] of cases) {
    const dir = fakeSite();
    const cacheDir = path.join(dir, '.yukari-cache');
    const warnings = [];
    const embedder = createEmbedder({ baseDir: dir, cacheDir, device: 'webgpu', log: { ...silent, warn: (...a) => warnings.push(format(...a)) } });
    const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
    Object.assign(fake, output, { healthyRuns: 1 });
    await assert.rejects(embedder.embed(['記事A']), { message });
    assert.deepEqual(warnings, [`yukari: device "webgpu" で計算できないため cpu で続けます(${message})`]);
    assert.equal(fs.existsSync(cacheDir), false);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('device で計算に失敗したら、cpu で読み込み直して続ける', async () => {
  const dir = fakeSite();
  const warnings = [];
  const embedder = createEmbedder({ baseDir: dir, cacheDir: path.join(dir, '.yukari-cache'), device: 'webgpu', log: { ...silent, warn: (...a) => warnings.push(a) } });
  assert.equal(embedder.available, true);
  const vectors = await embedder.embed(['記事A', '記事B']);
  assert.deepEqual(vectors, [unit(0), unit(0)]);
  assert.equal(embedder.device, 'cpu');
  assert.equal(warnings.length, 1);

  // 次の生成でも、失敗した device には戻らない
  await embedder.embed(['記事C']);
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  assert.deepEqual(fake.loads, ['webgpu', 'cpu']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('device でモデルを読み込めなければ、警告して cpu で続け、次の生成でもその device に戻らない', async () => {
  const dir = fakeSite();
  const warnings = [];
  const embedder = createEmbedder({ baseDir: dir, cacheDir: path.join(dir, '.yukari-cache'), device: 'webgpu', log: { ...silent, warn: (...a) => warnings.push(format(...a)) } });
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  fake.loadBroken = ['webgpu'];
  assert.deepEqual(await embedder.embed(['記事A']), [unit(0)]);
  assert.equal(embedder.device, 'cpu');
  assert.deepEqual(warnings, ['yukari: device "webgpu" でモデルを読み込めないため cpu で続けます(no adapter)']);

  await embedder.embed(['記事B']);
  assert.deepEqual(fake.loads, ['webgpu', 'cpu']);
  assert.equal(warnings.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cpu でもモデルを読み込めなければ例外を投げ、次の生成で cpu の読み込みからやり直す', async () => {
  const dir = fakeSite();
  const warnings = [];
  const embedder = createEmbedder({ baseDir: dir, cacheDir: path.join(dir, '.yukari-cache'), device: 'webgpu', log: { ...silent, warn: (...a) => warnings.push(format(...a)) } });
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  fake.loadBroken = ['webgpu', 'cpu'];
  await assert.rejects(embedder.embed(['記事A']), /no adapter/);
  assert.deepEqual(fake.loads, ['webgpu', 'cpu']);
  assert.equal(warnings.length, 1);

  fake.loadBroken = [];
  assert.deepEqual(await embedder.embed(['記事A']), [unit(0)]);
  assert.deepEqual(fake.loads, ['webgpu', 'cpu', 'cpu']);
  assert.equal(warnings.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('途中で計算に失敗したら、計算済みの記事を残し、続きだけを cpu で計算する', async () => {
  const dir = fakeSite();
  const warnings = [];
  const infos = [];
  const log = { info: (...a) => infos.push(format(...a)), warn: (...a) => warnings.push(format(...a)) };
  const embedder = createEmbedder({ baseDir: dir, cacheDir: path.join(dir, '.yukari-cache'), device: 'webgpu', log });
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  fake.healthyRuns = 1;
  assert.deepEqual(await embedder.embed(['記事A', '記事B', '記事C']), [unit(0), unit(0), unit(0)]);
  assert.deepEqual(fake.runs, [['webgpu', '記事A'], ['cpu', '記事B'], ['cpu', '記事C']]);
  assert.deepEqual(warnings, ['yukari: device "webgpu" で計算できないため cpu で続けます(device lost)']);
  assert.equal(infos.length, 1);
  assert.match(infos[0], /^yukari: 3 posts embedded on cpu, \d+ ms$/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cpu に切り替えても計算に失敗したら、次の生成で読み込みからやり直す', async () => {
  const dir = fakeSite();
  const embedder = createEmbedder({ baseDir: dir, cacheDir: path.join(dir, '.yukari-cache'), device: 'webgpu', log: silent });
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  fake.cpuBroken = true;
  await assert.rejects(embedder.embed(['記事A']), /device lost/);
  assert.deepEqual(fake.loads, ['webgpu', 'cpu']);

  fake.cpuBroken = false;
  assert.deepEqual(await embedder.embed(['記事A']), [unit(0)]);
  assert.deepEqual(fake.loads, ['webgpu', 'cpu', 'cpu']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('キャッシュを読み込めなければ、警告してすべて計算し直し、次からは警告しない', async () => {
  const dir = fakeSite();
  const cacheDir = path.join(dir, '.yukari-cache');
  fs.mkdirSync(cacheDir);
  fs.writeFileSync(path.join(cacheDir, 'embeddings.json'), '{broken');
  const warnings = [];
  const log = { ...silent, warn: (...a) => warnings.push(format(...a)) };

  assert.deepEqual(await createEmbedder({ baseDir: dir, cacheDir, log }).embed(['記事A']), [unit(0)]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^yukari: ベクトルのキャッシュ .*embeddings\.json を読み込めないため、すべて計算し直します\(.+\)$/);

  // 計算し直したものが保存されている
  const next = createEmbedder({ baseDir: dir, cacheDir, log });
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  assert.deepEqual(await next.embed(['記事A']), [unit(0)]);
  assert.deepEqual(fake.loads, ['cpu']);
  assert.equal(warnings.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('キャッシュを保存できなくても、警告して計算したベクトルを返し、次の生成でもう一度保存する', async () => {
  const dir = fakeSite();
  const cacheDir = path.join(dir, '.yukari-cache');
  const file = path.join(cacheDir, 'embeddings.json');
  const warnings = [];
  const embedder = createEmbedder({ baseDir: dir, cacheDir, log: { ...silent, warn: (...a) => warnings.push(format(...a)) } });
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  fs.mkdirSync(file, { recursive: true });
  for (const times of [1, 2]) {
    assert.deepEqual(await embedder.embed(['記事A']), [unit(0)]);
    assert.equal(warnings.length, times);
    assert.match(warnings.at(-1), /^yukari: ベクトルのキャッシュ .*embeddings\.json を保存できないため、保存せずに続けます\([A-Z]+\)$/);
  }

  fs.rmdirSync(file);
  assert.deepEqual(await embedder.embed(['記事A']), [unit(0)]);
  assert.equal(warnings.length, 2);
  assert.equal(fake.runs.length, 1);
  assert.deepEqual(new EmbeddingCache(file).get('記事A'), unit(0));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('その生成で渡した記事のベクトルだけをキャッシュに残す。失敗した生成の記事は、次の生成に持ち越さない', async () => {
  const dir = fakeSite();
  const cacheDir = path.join(dir, '.yukari-cache');
  const file = path.join(cacheDir, 'embeddings.json');
  const embedder = createEmbedder({ baseDir: dir, cacheDir, device: 'cpu', log: silent });
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  await embedder.embed(['記事A', '記事B']);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).entries).length, 2);

  fake.cpuBroken = true;
  await assert.rejects(embedder.embed(['記事B', '記事C']), /device lost/);
  fake.cpuBroken = false;
  await embedder.embed(['記事A']);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).entries).length, 1);
  assert.deepEqual(new EmbeddingCache(file).get('記事A'), unit(0));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('変わった記事が無ければ、キャッシュのファイルを書き直さない', async () => {
  const dir = fakeSite();
  const cacheDir = path.join(dir, '.yukari-cache');
  const file = path.join(cacheDir, 'embeddings.json');
  await createEmbedder({ baseDir: dir, cacheDir, log: silent }).embed(['記事A']);

  const next = createEmbedder({ baseDir: dir, cacheDir, log: silent });
  fs.rmSync(file); // 書き直せば、また現れる
  await next.embed(['記事A']);
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('最初から cpu で計算に失敗したときも、次の生成で読み込みからやり直す', async () => {
  const dir = fakeSite();
  const embedder = createEmbedder({ baseDir: dir, cacheDir: path.join(dir, '.yukari-cache'), device: 'cpu', log: silent });
  const fake = require(path.join(dir, 'node_modules', '@huggingface', 'transformers'));
  fake.cpuBroken = true;
  await assert.rejects(embedder.embed(['記事A']), /device lost/);
  assert.deepEqual(fake.loads, ['cpu']);

  fake.cpuBroken = false;
  assert.deepEqual(await embedder.embed(['記事A']), [unit(0)]);
  assert.deepEqual(fake.loads, ['cpu', 'cpu']);
  fs.rmSync(dir, { recursive: true, force: true });
});
