'use strict';

// front matter の permalink の重複などで、複数の記事が同じ URL になることがある。
// Hexo はそのうちの1件だけを出力するので、関連記事の計算でも1件として扱う。

// 日付の古い記事を代表にする。Hexo は新しい順に書き出し、同じ URL には後から書いたものが残るため。
// 日付も同じなら source の順で決め、記事の並び順に左右されないようにする
const precedes = (a, b) => {
  const diff = a.date.valueOf() - b.date.valueOf();
  return diff !== 0 ? diff < 0 : String(a.source) < String(b.source);
};

/**
 * 同じ URL になる記事をまとめる。
 * @template {{path: string, source?: string, date: {valueOf(): number}}} Post
 * @param {Post[]} posts
 * @param {(path: string) => string} format 記事のパスを、出力先を表す形にそろえる関数(Hexo の route.format)
 * @returns {Array<{route: string, primary: Post, posts: Post[]}>} 最初に出てきた順。posts は同じ URL の記事すべて、primary はその代表
 */
const groupByRoute = (posts, format) => {
  const byRoute = new Map();
  for (const post of posts) {
    const route = format(post.path);
    byRoute.set(route, [...(byRoute.get(route) || []), post]);
  }
  return [...byRoute].map(([route, same]) => ({
    route,
    primary: same.reduce((primary, post) => (precedes(post, primary) ? post : primary)),
    posts: same,
  }));
};

module.exports = { groupByRoute };
