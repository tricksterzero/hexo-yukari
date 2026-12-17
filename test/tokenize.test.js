'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { tokenize, stripMarkup } = require('../lib/tokenize');

test('漢字・カタカナ・英数字の連続を語にし、ひらがなを捨てる', () => {
  assert.deepEqual(
    tokenize('スラッシュアックスの装備は大剣と弓', { bigram: false }),
    ['スラッシュアックス', '装備', '大剣', '弓'],
  );
});

test('1文字の漢字の直後がひらがななら動詞・形容詞の語幹として捨てる', () => {
  assert.deepEqual(tokenize('記事を書いて良いと言った', { bigram: false }), ['記事']);
});

test('3文字以上の漢字の連続は2文字ずつにも分ける', () => {
  assert.deepEqual(tokenize('高難易度', { bigram: true }), ['高難易度', '高難', '難易', '易度']);
});

test('bigram を渡さなければ、3文字以上の漢字の連続を2文字ずつにも分ける', () => {
  assert.deepEqual(tokenize('高難易度'), ['高難易度', '高難', '難易', '易度']);
});

test('全角英数字と半角カタカナをそろえ、英字は小文字にする', () => {
  assert.deepEqual(tokenize('ＨｅｘｏとｶﾀｶﾅとNexT', { bigram: false }), ['hexo', 'カタカナ', 'next']);
});

test('数字だけの語とカタカナ1文字の語は捨てる', () => {
  assert.deepEqual(tokenize('2026年版のア', { bigram: false }), ['年版']);
});

test('コード・タグプラグイン・URL・HTML を取り除き、リンクの文字は残す', () => {
  const md = '[関連記事](/a.html)\n```js\nconst x = 1;\n```\n{% tweet 123 %}\n<div class="x">本文</div> https://example.com/path\n~~~\n除く\n~~~';
  assert.equal(stripMarkup(md).replace(/\s+/g, ' ').trim(), '関連記事 本文');
});

test('画像とリンクの URL に対になった括弧があっても、URL の後ろの部分を残さない', () => {
  const md = '![その1の結果](/images/OC1(6000MT)_20241208.webp)\n[解説](https://example.com/A_(B) "linux")';
  assert.equal(stripMarkup(md).replace(/\s+/g, ' ').trim(), '解説');
});

test('対にならない「(」があれば、画像とリンクは最初の「)」までとする', () => {
  const md = '[Guide](/guide "Build (notes") End ![Alt](/a.webp "Build (notes") [Doc](/docs/A\\(B) 本文';
  assert.equal(stripMarkup(md).replace(/\s+/g, ' ').trim(), 'Guide End Doc 本文');
});

test('タグでない「<」から次の「>」までは消さない', () => {
  assert.equal(stripMarkup('1 < 2 の比較と、矢印 -> の説明'), '1 < 2 の比較と、矢印 -> の説明');
});

test('補助平面の漢字も1文字として数える', () => {
  assert.deepEqual(tokenize('𠮷い', { bigram: false }), []);
  assert.deepEqual(tokenize('𠮷野家', { bigram: true }), ['𠮷野家', '𠮷野', '野家']);
});

test('英数字の語の末尾のピリオド・ハイフン・下線は外す', () => {
  assert.deepEqual(tokenize('Hexo. hexo v1.2. c++ c# node.js', { bigram: false }), ['hexo', 'hexo', 'v1.2', 'c++', 'c#', 'node.js']);
});
