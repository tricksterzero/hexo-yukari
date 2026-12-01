/* global hexo */
'use strict';

const path = require('path');
const { relate } = require('./lib/relate');
const { createLinkResolver } = require('./lib/links');
const { groupByRoute } = require('./lib/routes');
const { normalizeConfig } = require('./lib/config');

const config = normalizeConfig(hexo.config.yukari, hexo.log.warn.bind(hexo.log));
// 意味ベクトル(lib/embed.js)。使うにはサイト側に @huggingface/transformers を入れる
const { embedding } = config;

// 関連記事の計算の入力(docs)と、記事の _id からその id を引く pathOf を作る。
// _id は db.json を作り直すたびに変わるので、同点の並びや計算順を決める id には path を使う。同じ URL の記事は代表の path にそろえる
const buildDocs = (groups, linksOf) => {
  const pathOf = new Map(groups.flatMap(({ primary, posts }) => posts.map((post) => [post._id, primary.path])));
  const docs = groups.map(({ primary: post }) => ({
    id: post.path,
    title: post.title || '',
    text: post._content || '',
    date: post.date.valueOf(),
    links: linksOf(post).map((id) => pathOf.get(id)),
  }));
  return { docs, pathOf };
};

if (config.enable) {
  /** @type {Map<string, string[]>} 記事の _id → 関連記事の path(表示順) */
  let relatedPaths = new Map();
  let embedder;

  // 意味ベクトルを求める。使わないか、使えなければ undefined
  const embedDocs = async (docs) => {
    if (!embedding.enable || !docs.length) return undefined;
    // Transformers.js の読み込みには時間がかかるので、hexo new などでは読み込まず、最初の生成で読み込む
    const { createEmbedder, embeddingText } = require('./lib/embed');
    if (!embedder) {
      embedder = createEmbedder({
        baseDir: hexo.base_dir,
        cacheDir: path.join(hexo.base_dir, '.yukari-cache'),
        device: embedding.device,
        log: hexo.log,
      });
    }
    if (!embedder.available) return undefined;
    try {
      return await embedder.embed(docs.map((d) => embeddingText(d.title, d.text)));
    } catch (err) {
      hexo.log.warn('yukari: 意味ベクトルを使えないため、本文の語で判定します(%s)', String(err.message).split('\n')[0]);
      return undefined;
    }
  };

  // 記事の描画状況(db.json のキャッシュ)に左右されないよう、生成のたびに Markdown の本文から計算する
  hexo.extend.filter.register('before_generate', async function () {
    const started = Date.now();
    const posts = hexo.locals.get('posts').toArray();
    if (config.count === 0) {
      relatedPaths = new Map();
      return;
    }
    const linksOf = createLinkResolver(posts, hexo.config);
    const groups = groupByRoute(posts, (p) => hexo.route.format(p));
    for (const { route, posts: same } of groups) {
      if (same.length > 1) hexo.log.warn('yukari: 次の記事は同じ URL(%s)になるため、関連記事では1件として扱います: %s', route, same.map((post) => post.source).join(', '));
    }
    const { docs, pathOf } = buildDocs(groups, linksOf);

    const vectors = await embedDocs(docs);
    // relate() の例外は意味ベクトルの失敗ではないので、本文の語に切り替えずにそのまま伝える
    const vectorSignal = embedding.combine ? 'both' : 'embedding';
    const signal = vectors ? vectorSignal : 'text';
    const input = vectors ? docs.map((d, i) => ({ ...d, embedding: vectors[i] })) : docs;
    const result = relate(input, { count: config.count, signal });

    relatedPaths = new Map(posts.map((post) => [post._id, result.get(pathOf.get(post._id)).related]));

    const fallback = [...result.values()].filter((r) => r.fallback).length;
    hexo.log.info('yukari: %d posts, %d without related posts, signal %s, %d ms', docs.length, fallback, signal, Date.now() - started);
  });

  // テーマには page.related_posts(記事の path の配列)として渡す。NexT はこの形をそのまま表示できる。
  // 他のプラグインが db.json に残した値で表示されないよう、記事のページでは必ず上書きする
  hexo.extend.filter.register('template_locals', (locals) => {
    if (locals.page && locals.page.__post) {
      locals.page.related_posts = relatedPaths.get(locals.page._id) || [];
    }
    return locals;
  });
}
