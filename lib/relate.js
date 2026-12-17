'use strict';

const { tokenize } = require('./tokenize');

// 関連の近さ: mutual proximity(MP)。記事Aから見てBより遠い記事、かつBから見てAより遠い記事の割合で、
// 両方向の順位がどちらも高い組ほど大きい(Schnitzer ら 2012「Local and Global Scaling Reduce Hubs in Space」
// JMLR 13、3.2.1節の経験分布による定義)。
// 類似度そのものではなく両方向の順位で近さを測るので、多くの記事と似ている記事(ハブ)が並びすぎるのを抑えつつ、
// 片方向にしか上位に入らない記事にも候補を出せる。
// 調整値は表示件数 count だけで、類似度の閾値は持たない。
//
// 近さを測る信号(signal)は3つから選ぶ。
// - text: 本文の語(TF-IDF のコサイン)。重みのある語を1つも共有しない記事は候補にしない
// - embedding: 意味ベクトル(lib/embed.js)のコサイン。語が重ならなくても話題が近い記事を拾う
// - both: 両方の MP の平均。MP はどちらも0〜1の割合なので、重みを調整せずに足せる

/**
 * @typedef {object} Doc
 * @property {string} id
 * @property {string} title
 * @property {string} text 本文(Markdown)
 * @property {number} date 公開日時(ミリ秒)
 * @property {string[]} [links] 本文からリンクしている記事の id
 * @property {number[]} [embedding] 意味ベクトル。signal が embedding か both のとき必須
 */

/**
 * @typedef {object} Result
 * @property {string[]} related 表示する記事の id(表示順)
 * @property {boolean} fallback 関連記事が無かったとき true。related は本文でリンク済みの記事になり、それも無ければ空
 */

// 語の出現回数から、TF-IDF を単位ベクトルにしたものを作る(tf は 1 + log)
const buildVectors = (docs) => {
  const counts = docs.map((d) => {
    const c = new Map();
    for (const t of tokenize(`${d.title}\n${d.text}`)) c.set(t, (c.get(t) || 0) + 1);
    return c;
  });
  const df = new Map();
  for (const c of counts) for (const t of c.keys()) df.set(t, (df.get(t) || 0) + 1);

  const n = docs.length;
  return counts.map((c) => {
    const v = new Map();
    let squaredSum = 0;
    for (const [t, k] of c) {
      const d = df.get(t);
      if (d < 2) continue; // 1記事にしか出ない語は、記事どうしの類似度に寄与しない
      const w = (1 + Math.log(k)) * Math.log(n / d);
      v.set(t, w);
      squaredSum += w * w;
    }
    const norm = Math.sqrt(squaredSum);
    if (norm > 0) for (const [t, w] of v) v.set(t, w / norm);
    return v;
  });
};

const dot = (a, b) => {
  const [shorter, longer] = b.size < a.size ? [b, a] : [a, b];
  let s = 0;
  for (const [t, x] of shorter) {
    const y = longer.get(t);
    if (y) s += x * y;
  }
  return s;
};

// 記事の組ごとの値を対称な行列にする。足し算の順序を id の順で固定し、入力の並びが変わっても同じ値になるようにする
const symmetric = (docs, f) => {
  const n = docs.length;
  const m = docs.map(() => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const s = docs[i].id < docs[j].id ? f(i, j) : f(j, i);
      m[i][j] = s;
      m[j][i] = s;
    }
  }
  return m;
};

// 意味ベクトルから全記事の平均を引いて単位ベクトルにする(中心化)。
// 文章埋め込みは全体がある方向に偏るため、引かないと多くの記事と似る記事(ハブ)ができやすい
const centerVectors = (docs) => {
  const dim = docs[0].embedding.length;
  const mean = new Float64Array(dim);
  // 平均も id の順で足す
  for (const d of [...docs].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    for (let k = 0; k < dim; k++) mean[k] += d.embedding[k] / docs.length;
  }
  return docs.map((d) => {
    const v = d.embedding.map((x, k) => x - mean[k]);
    const norm = Math.hypot(...v);
    return norm > 0 ? v.map((x) => x / norm) : v;
  });
};

const cosine = (a, b) => {
  let s = 0;
  for (let k = 0; k < a.length; k++) s += a[k] * b[k];
  return s;
};

// MP: Aから見てBより遠く(類似度が低く)、かつBから見てAより遠い記事の数 / 記事数。
// 候補にしない組(isPair が false)は計算しない。記事数の3乗に比例する
const mutualProximity = (sim, isPair) => {
  const n = sim.length;
  const mp = sim.map(() => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    const si = sim[i];
    for (let j = i + 1; j < n; j++) {
      if (!isPair(i, j)) continue;
      const s = si[j];
      const sj = sim[j];
      let c = 0;
      for (let k = 0; k < n; k++) if (k !== i && k !== j && si[k] < s && sj[k] < s) c++;
      mp[i][j] = c / n;
      mp[j][i] = c / n;
    }
  }
  return mp;
};

// 多様性: 近い順に並べた候補のうち、表示件数の DIVERSITY_POOL 倍までから選ぶ。規則は HNSW の近傍選択
// (Malkov & Yashunin「Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs」
// arXiv:1603.09320 の Algorithm 4)と同じで、選び済みのどの記事よりも元の記事に近い(類似度が高い)候補だけを採り、
// 足りなければ捨てた候補を近い順に足す。シリーズものの回どうしのように互いに近い記事が、枠を埋めるのを防ぐ。
// 候補を絞らないと、選び済みの記事から遠いという理由で関係の薄い記事まで採るため、範囲は表示件数から決める
const DIVERSITY_POOL = 4;

/**
 * @param {number[]} ranked 記事 i の候補(近い順)
 * @param {ArrayLike<number>[]} sim 類似度の行列
 * @param {number} i
 * @param {number} count
 * @returns {number[]} 選んだ候補(選んだ順)
 */
const selectDiverse = (ranked, sim, i, count) => {
  const picked = [];
  const discarded = [];
  for (const e of ranked.slice(0, count * DIVERSITY_POOL)) {
    if (picked.length >= count) break;
    if (picked.every((r) => sim[i][e] > sim[e][r])) picked.push(e);
    else discarded.push(e);
  }
  for (const e of discarded) {
    if (picked.length >= count) break;
    picked.push(e);
  }
  return picked;
};

const textSimilarity = (docs) => {
  const vectors = buildVectors(docs);
  return symmetric(docs, (i, j) => dot(vectors[i], vectors[j]));
};

const embeddingSimilarity = (docs) => {
  const vectors = centerVectors(docs);
  return symmetric(docs, (i, j) => cosine(vectors[i], vectors[j]));
};

// 信号ごとの、類似度の行列の作り方。MP はそれぞれの行列から求めて平均する。
// 最後の行列を、MP が同点のときの比較と多様性の判定に使う
const SIMILARITIES = {
  text: [textSimilarity],
  embedding: [embeddingSimilarity],
  both: [textSimilarity, embeddingSimilarity],
};
const SIGNALS = Object.keys(SIMILARITIES);

// 同じ大きさの行列の、要素ごとの平均
const averageMatrices = (matrices) => matrices[0].map((row, i) => row.map((_, j) => matrices.reduce((s, m) => s + m[i][j], 0) / matrices.length));

/**
 * 記事の組ごとの近さ。
 * @param {Doc[]} docs 1件以上。意味ベクトルを使う信号では、全記事に同じ次元の embedding があること
 * @param {'text' | 'embedding' | 'both'} signal
 * @returns {{sim: Float64Array[], score: Float64Array[], isCandidate: (i: number, j: number) => boolean}}
 *   sim: 類似度の行列。score: MP の行列。isCandidate: 組を関連記事の候補にするか
 */
const measure = (docs, signal) => {
  const sims = SIMILARITIES[signal].map((similarity) => similarity(docs));
  const sim = sims[sims.length - 1];
  // 本文の語だけで測るときは、重みのある語を1つも共有しない記事を候補にしない。意味ベクトルを使うときは全記事が候補
  const isCandidate = signal === 'text' ? (i, j) => sim[i][j] > 0 : () => true;
  const score = averageMatrices(sims.map((m) => mutualProximity(m, isCandidate)));
  return { sim, score, isCandidate };
};

// 記事 i から見た近い順の比較関数。
// MP は件数の比なので同点が多い。類似度、パスの順の順で決め、ビルドごとに結果が揺れないようにする
const byNearness = (docs, { score, sim }, i) => (a, b) => score[i][b] - score[i][a] || sim[i][b] - sim[i][a] || (docs[a].id < docs[b].id ? -1 : 1);

// 表示順。新しい記事を先に出す。古い記事にたどり着いた読者を、同じ話題の新しい記事へ案内するため
const displayOrder = (docs, measured, i, picked) => {
  const nearness = byNearness(docs, measured, i);
  const newer = picked.filter((j) => docs[j].date > docs[i].date).sort(nearness);
  const older = picked.filter((j) => docs[j].date <= docs[i].date).sort(nearness);
  return [...newer, ...older].map((j) => docs[j].id);
};

/**
 * 記事 i の関連記事を選ぶ。
 * @param {Doc[]} docs
 * @param {ReturnType<typeof measure>} measured
 * @param {number} i
 * @param {Set<number>} linked 記事 i が本文でリンクしている記事(i 自身は含まない)
 * @param {number} count
 * @returns {Result}
 */
const selectRelated = (docs, measured, i, linked, count) => {
  const { sim, isCandidate } = measured;
  const nearness = byNearness(docs, measured, i);
  // 本文でリンク済みの記事は読者の目にすでに入っているので、候補から外してから選ぶ
  const candidates = [];
  for (let j = 0; j < docs.length; j++) if (j !== i && isCandidate(i, j) && !linked.has(j)) candidates.push(j);
  const related = selectDiverse(candidates.sort(nearness), sim, i, count);
  if (related.length) return { related: displayOrder(docs, measured, i, related), fallback: false };
  const substitutes = [...linked].sort(nearness).slice(0, count);
  return { related: displayOrder(docs, measured, i, substitutes), fallback: true };
};

// 意味ベクトルが、全記事で同じ次元の有限な数値の配列になっているか
const validEmbeddings = (docs) => {
  const dim = docs[0].embedding && docs[0].embedding.length;
  if (!dim) return false;
  return docs.every((d) => d.embedding && d.embedding.length === dim && Array.prototype.every.call(d.embedding, Number.isFinite));
};

// 2回目に出てきた最初の値。無ければ undefined
const findDuplicate = (values) => values.find((value, i) => values.indexOf(value) !== i);

/**
 * 全記事の関連記事を求める。
 * @param {Doc[]} docs id は記事ごとに違うこと
 * @param {{count?: number, signal?: 'text' | 'embedding' | 'both'}} [options] count: 表示件数。signal: 近さを測る信号
 * @returns {Map<string, Result>}
 */
const relate = (docs, { count = 5, signal = 'text' } = {}) => {
  if (!SIGNALS.includes(signal)) throw new Error(`unknown signal: ${signal}`);
  if (!Number.isInteger(count) || count < 0) throw new Error(`count must be a non-negative integer: ${count}`);
  const duplicated = findDuplicate(docs.map((d) => d.id));
  if (duplicated !== undefined) throw new Error(`doc ids must be unique: ${duplicated}`);
  if (docs.length === 0) return new Map();
  if (SIMILARITIES[signal].includes(embeddingSimilarity) && !validEmbeddings(docs)) {
    throw new Error(`signal "${signal}" needs embedding of the same dimension for every doc`);
  }
  const measured = measure(docs, signal);

  const index = new Map(docs.map((d, i) => [d.id, i]));
  return new Map(docs.map((d, i) => {
    const linked = new Set((d.links || []).map((id) => index.get(id)).filter((j) => j !== undefined && j !== i));
    return [d.id, selectRelated(docs, measured, i, linked, count)];
  }));
};

module.exports = { relate, selectDiverse, SIGNALS, DIVERSITY_POOL };
