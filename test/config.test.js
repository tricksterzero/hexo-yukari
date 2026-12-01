'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { format } = require('util');
const { normalizeConfig } = require('../lib/config');

const collect = () => {
  const warnings = [];
  return { warnings, warn: (...a) => warnings.push(a) };
};

test('書かなければ既定の設定になる', () => {
  const { warnings, warn } = collect();
  assert.deepEqual(normalizeConfig(undefined, warn), {
    enable: true, count: 5, embedding: { enable: false, combine: false, device: 'cpu' },
  });
  assert.equal(warnings.length, 0);
});

test('yukari: false でプラグイン全体を無効にする', () => {
  assert.equal(normalizeConfig(false, () => {}).enable, false);
});

test('count は0以上の整数だけを受け付け、それ以外は警告して既定値に戻す', () => {
  for (const count of [0, 1, 10]) assert.equal(normalizeConfig({ count }, () => {}).count, count);
  for (const count of [-1, 2.5, '3', 'abc', true]) {
    const { warnings, warn } = collect();
    assert.equal(normalizeConfig({ count }, warn).count, 5, `count: ${JSON.stringify(count)}`);
    assert.equal(warnings.length, 1);
  }
});

test('真偽値でない enable は警告して既定値に戻す', () => {
  const { warnings, warn } = collect();
  assert.equal(normalizeConfig({ enable: 'false' }, warn).enable, true);
  assert.equal(warnings.length, 1);
});

test('embedding: true で意味ベクトルを有効にする。オブジェクトなら各項目を読む', () => {
  assert.equal(normalizeConfig({ embedding: true }, () => {}).embedding.enable, true);
  assert.deepEqual(
    normalizeConfig({ embedding: { enable: true, combine: true, device: 'webgpu' } }, () => {}).embedding,
    { enable: true, combine: true, device: 'webgpu' },
  );
});

test('オブジェクトでも真偽値でもない yukari は、警告して既定の設定にする', () => {
  for (const raw of [1, 'text', []]) {
    const { warnings, warn } = collect();
    assert.deepEqual(normalizeConfig(raw, warn), normalizeConfig(undefined, () => {}), JSON.stringify(raw));
    assert.deepEqual(warnings, [['yukari: 設定 yukari はオブジェクトで書いてください。既定の設定で続けます']]);
  }
});

test('オブジェクトでも真偽値でもない embedding は、警告して意味ベクトルを使わない', () => {
  for (const embedding of [1, 'text', []]) {
    const { warnings, warn } = collect();
    assert.deepEqual(normalizeConfig({ embedding }, warn).embedding, { enable: false, combine: false, device: 'cpu' }, JSON.stringify(embedding));
    assert.deepEqual(warnings, [['yukari: 設定 yukari.embedding はオブジェクトで書いてください。意味ベクトルを使わずに続けます']]);
  }
});

test('空でない文字列以外の device は、警告して cpu にする', () => {
  for (const device of ['', 1, true, {}]) {
    const { warnings, warn } = collect();
    assert.equal(normalizeConfig({ embedding: { device } }, warn).embedding.device, 'cpu', JSON.stringify(device));
    assert.equal(format(...warnings[0]), 'yukari: 設定 yukari.embedding.device は文字列で書いてください。cpu で続けます');
    assert.equal(warnings.length, 1);
  }
});

test('警告には項目の名前と、続けるときの既定値を書く', () => {
  const { warnings, warn } = collect();
  normalizeConfig({ enable: 'x', count: 'x', embedding: { enable: 'x', combine: 'x' } }, warn);
  assert.deepEqual(warnings.map((w) => format(...w)), [
    'yukari: 設定 yukari.enable は true か false で書いてください。true で続けます',
    'yukari: 設定 yukari.count は0以上の整数で書いてください。5 で続けます',
    'yukari: 設定 yukari.embedding.enable は true か false で書いてください。false で続けます',
    'yukari: 設定 yukari.embedding.combine は true か false で書いてください。false で続けます',
  ]);
});

test('null の項目は、書かなかったものとして扱う', () => {
  const { warnings, warn } = collect();
  const raw = { enable: null, count: null, embedding: { enable: null, combine: null, device: null } };
  assert.deepEqual(normalizeConfig(raw, warn), normalizeConfig(undefined, () => {}));
  assert.deepEqual(normalizeConfig({ embedding: null }, warn), normalizeConfig(null, () => {}));
  assert.equal(warnings.length, 0);
});
