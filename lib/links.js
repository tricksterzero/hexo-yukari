'use strict';

// 記事の本文(Markdown)から、同じサイトの他の記事へのリンクを拾う。
// 本文でリンク済みの記事は読者の目にすでに入っているので、関連記事の欄には出さない。

const LINK_PATTERNS = [
  /\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, // [文字](URL)
  /\bhref\s*=\s*["']([^"']+)["']/gi, // <a href="URL">
  /^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm, // [参照]: URL
];
const POST_TAG = /\{%\s*post_(?:link|path)\s+("([^"]+)"|'([^']+)'|(\S+))/g; // {% post_link slug %}

// 「100%」のように % を含むパスは decodeURI が例外を投げるので、そのときは元の文字列のまま比べる
const safeDecode = (value) => {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
};

// 読者に見えるリンクだけを拾うため、コード・インラインコード・コメントの中は除く
const stripNonLinks = (source) => String(source || '')
  .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' ')
  .replace(/`[^`\n]*`/g, ' ')
  .replace(/<!--[\s\S]*?-->/g, ' ');

// 記事のパスを、デコードした先頭のスラッシュなしの形にそろえる
const normalizePath = (path) => safeDecode(String(path)).replace(/^\//, '');

// 同じ記事を指す別の書き方(index.html の有無、末尾のスラッシュの有無、.html の有無)
const aliasPaths = (path) => {
  if (path.endsWith('/index.html') || path.endsWith('/')) {
    const dir = path.replace(/\/index\.html$/, '/');
    return [dir, `${dir}index.html`, dir.slice(0, -1)];
  }
  return path.endsWith('.html') ? [path.slice(0, -'.html'.length)] : [];
};

// パスから記事の _id を引く。別の書き方より、記事そのもののパスを優先する
const buildPathIndex = (posts) => {
  const byPath = new Map();
  for (const p of posts) byPath.set(normalizePath(p.path), p._id);
  for (const p of posts) {
    for (const path of aliasPaths(normalizePath(p.path))) if (!byPath.has(path)) byPath.set(path, p._id);
  }
  return byPath;
};

// post_link・post_path に書くスラッグかファイル名(_posts/ からの相対パス、拡張子なし)から記事の _id を引く
const buildSlugIndex = (posts) => {
  const bySlug = new Map();
  for (const p of posts) {
    if (p.slug) bySlug.set(String(p.slug), p._id);
    if (p.source) bySlug.set(String(p.source).replace(/^_posts\//, '').replace(/\.[^.]+$/, ''), p._id);
  }
  return bySlug;
};

/**
 * @param {Array<{_id: string, path: string, slug?: string, source?: string}>} posts
 * @param {{url: string, root?: string}} config Hexo の設定(url と root を使う)
 * @returns {(post: {path: string, _content?: string}) => string[]} 本文がリンクしている記事の _id を返す関数
 */
const createLinkResolver = (posts, config) => {
  const site = new URL(config.url);
  const root = safeDecode((config.root || '/').replace(/\/?$/, '/'));

  const byPath = buildPathIndex(posts);
  const bySlug = buildSlugIndex(posts);

  const resolveUrl = (href, fromPath) => {
    let url;
    try {
      url = new URL(href, new URL(root + fromPath, site.origin));
    } catch {
      return undefined;
    }
    if (url.origin !== site.origin) return undefined;
    const path = safeDecode(url.pathname);
    if (!path.startsWith(root)) return undefined;
    return byPath.get(path.slice(root.length));
  };

  return (post) => {
    const body = stripNonLinks(post._content);
    const found = new Set();
    for (const pattern of LINK_PATTERNS) {
      for (const m of body.matchAll(pattern)) {
        const id = resolveUrl(m[1], String(post.path));
        if (id) found.add(id);
      }
    }
    for (const m of body.matchAll(POST_TAG)) {
      const id = bySlug.get(m[2] || m[3] || m[4]);
      if (id) found.add(id);
    }
    return [...found];
  };
};

module.exports = { createLinkResolver };
