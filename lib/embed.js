'use strict';

// 意味ベクトル(文章埋め込み)の部品。使うときだけ、サイト側に入れた @huggingface/transformers を読み込む。
// 本体はこの部品が無くても動き、依存も持たない。

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');
const { stripMarkup } = require('./tokenize');

// 日本語の文章埋め込みモデル ruri-v3-30m(Apache-2.0)。ONNX 版にはトークナイザーが無いので、トークナイザーは元のモデルから読む
const MODEL = 'onnx-community/ruri-v3-30m-ONNX';
const TOKENIZER = 'cl-nagoya/ruri-v3-30m';
const DTYPE = 'fp32';
const MAX_TOKENS = 8192; // 元のモデルの sentence_bert_config.json の max_seq_length
const DIM = 256; // ベクトルの次元(ONNX 版の config.json の hidden_size)
// キャッシュの鍵に含める。モデルや入力の作り方を変えたら上げ、古いベクトルを使わないようにする
const VERSION = `${MODEL}|${TOKENIZER}|${DTYPE}|${MAX_TOKENS}|1`;

/**
 * 意味ベクトルに渡す文章。タイトルと、記法を取り除いた本文。
 * @param {string} title
 * @param {string} content Markdown
 */
const embeddingText = (title, content) => `${title || ''}\n${stripMarkup(content).replace(/\s+/g, ' ').trim()}`;

const keyOf = (text) => crypto.createHash('sha256').update(`${VERSION}\n${text}`).digest('hex');

const isVector = (value) => Array.isArray(value) && value.length === DIM && value.every(Number.isFinite);

// キャッシュのファイルを読む。無いか、VERSION が違えば空。読めないか壊れていれば、警告して空にする
const readEntries = (file, warn) => {
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (json.version === VERSION && json.entries && typeof json.entries === 'object') {
      return new Map(Object.entries(json.entries));
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      warn('yukari: ベクトルのキャッシュ %s を読み込めないため、すべて計算し直します(%s)', file, err.code || String(err.message).split('\n')[0]);
    }
  }
  return new Map();
};

/**
 * 文章のハッシュをキーにしたベクトルのキャッシュ。変わった記事だけを計算し直す。
 * 作り直したベクトルは小数点以下5桁目付近で揺れることがあるので、キャッシュは結果を揃える役目も持つ。
 */
class EmbeddingCache {
  /**
   * @param {string} file
   * @param {(format: string, ...args: unknown[]) => void} [warn] ファイルを読み込めないときの警告の出力先
   */
  constructor(file, warn = () => {}) {
    this.file = file;
    this.entries = readEntries(file, warn);
    this.used = new Set();
    this.dirty = false;
  }

  /** 生成の始めに呼ぶ。前の生成が途中で失敗していても、その生成で使った記録を持ち越さない */
  begin() {
    this.used.clear();
  }

  /** 形の正しいベクトルだけを返す。壊れた値は無いものとして計算し直させる */
  get(text) {
    const key = keyOf(text);
    this.used.add(key);
    const vector = this.entries.get(key);
    return isVector(vector) ? vector : undefined;
  }

  set(text, vector) {
    const key = keyOf(text);
    this.used.add(key);
    this.entries.set(key, vector);
    this.dirty = true;
  }

  /** 今回使わなかった記事(削除・変更された記事)のベクトルを捨てて保存する */
  save() {
    for (const key of this.entries.keys()) {
      if (!this.used.has(key)) {
        this.entries.delete(key);
        this.dirty = true;
      }
    }
    this.used.clear();
    if (!this.dirty) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // 書き込みの途中で止まっても壊れたファイルが残らないよう、一時ファイルに書いてから置き換える
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: VERSION, entries: Object.fromEntries(this.entries) }));
    fs.renameSync(temp, this.file);
    this.dirty = false;
  }
}

// 1件ずつ(パディング無し)渡すので、全トークンの平均がそのまま mean pooling になる
const encode = async ({ tokenizer, model }, text) => {
  const { last_hidden_state: h } = await model(tokenizer(text, { truncation: true, max_length: MAX_TOKENS }));
  const [, n, dim] = h.dims;
  const v = new Float64Array(dim);
  for (let i = 0; i < n; i++) for (let j = 0; j < dim; j++) v[j] += h.data[i * dim + j];
  const norm = Math.hypot(...v);
  // 桁を落としてキャッシュを小さくし、計算の細かな揺れが結果に出にくくする
  return Array.from(v, (x) => Math.round((x / norm) * 1e5) / 1e5);
};

/**
 * モデルの読み込みと、使う device の管理。読み込んだモデルは次からも使う(hexo server では生成のたびに作り直さない)。
 * 指定の device で読み込みか計算に失敗したら、警告して cpu に切り替え、以後は cpu を使う
 * @param {{AutoTokenizer: object, AutoModel: object}} transformers
 * @param {string} device
 * @param {(format: string, ...args: unknown[]) => void} warn
 */
const createModelLoader = ({ AutoTokenizer, AutoModel }, device, warn) => {
  let loaded; // { tokenizer, model, device } のプロミス
  let preferred = device;

  // cpu で失敗したときは切り替え先が無いので、err をそのまま投げる
  const switchToCpu = (failed, reason, err) => {
    if (failed === 'cpu') throw err;
    warn('yukari: device "%s" で%sため cpu で続けます(%s)', failed, reason, String(err.message).split('\n')[0]);
    preferred = 'cpu';
  };

  const load = async () => {
    const tokenizer = await AutoTokenizer.from_pretrained(TOKENIZER);
    const loadModel = async () => ({ tokenizer, model: await AutoModel.from_pretrained(MODEL, { dtype: DTYPE, device: preferred }), device: preferred });
    try {
      return await loadModel();
    } catch (err) {
      switchToCpu(preferred, 'モデルを読み込めない', err);
      return loadModel();
    }
  };

  // 失敗したら次の生成で読み込みからやり直す
  const ready = () => {
    loaded = loaded || load().catch((err) => { loaded = undefined; throw err; });
    return loaded;
  };

  /**
   * モデルを渡して compute を実行する。読み込めても計算で失敗する device がありうるので、失敗したら cpu で読み込み直し、
   * compute をもう一度実行する
   * @param {(model: {tokenizer: Function, model: Function, device: string}) => Promise<void>} compute 2回目は続きから計算すること
   * @returns {Promise<string>} 計算に使った device
   */
  const run = async (compute) => {
    const model = await ready();
    try {
      await compute(model);
    } catch (err) {
      // 計算に失敗したモデルは捨て、次に使うときに読み込み直す
      loaded = undefined;
      switchToCpu(model.device, '計算できない', err);
      return run(compute);
    }
    return model.device;
  };

  return { ready, run };
};

/**
 * @param {{baseDir: string, cacheDir: string, device?: string, log: {info: Function, warn: Function}}} options
 *   baseDir: @huggingface/transformers を探すサイトのディレクトリ。cacheDir: ベクトルとモデルの置き場所。
 *   device: transformers.js の device(cpu / gpu / dml / webgpu / cuda など)。読み込めないか、計算に失敗したら cpu で続ける
 * @returns {{embed: ((texts: string[]) => Promise<number[][]>) | null, available: boolean, device: string | null}}
 *   available が false なら embed と device は null
 */
const createEmbedder = ({ baseDir, cacheDir, device = 'cpu', log }) => {
  let transformers;
  try {
    transformers = createRequire(path.join(baseDir, 'package.json'))('@huggingface/transformers');
  } catch (err) {
    log.warn('yukari: @huggingface/transformers を読み込めないため、意味ベクトルを使わずに本文の語で判定します(%s)', err.code || err.message);
    return { available: false, device: null, embed: null };
  }
  transformers.env.cacheDir = path.join(cacheDir, 'models');
  const warn = log.warn.bind(log);
  const cache = new EmbeddingCache(path.join(cacheDir, 'embeddings.json'), warn);
  const loader = createModelLoader(transformers, device, warn);

  // vectors の空きを計算して埋め、キャッシュにも入れる。途中で失敗しても、それまでに計算したものは残る
  const fillMissing = async (model, texts, vectors) => {
    for (let i = 0; i < texts.length; i++) {
      if (vectors[i]) continue;
      const vector = await encode(model, texts[i]);
      if (!isVector(vector)) throw new Error(`unexpected embedding (length ${vector.length})`);
      vectors[i] = vector;
      cache.set(texts[i], vector);
    }
  };

  const embedder = {
    available: true,
    device,
    /**
     * @param {string[]} texts embeddingText() で作った文章
     * @returns {Promise<number[][]>}
     */
    async embed(texts) {
      cache.begin();
      const vectors = texts.map((t) => cache.get(t));
      const missing = vectors.filter((v) => !v).length;
      if (missing) {
        await loader.ready(); // 下の計測に、最初のモデルの読み込みを含めない
        const started = Date.now();
        embedder.device = await loader.run((model) => fillMissing(model, texts, vectors));
        log.info('yukari: %d posts embedded on %s, %d ms', missing, embedder.device, Date.now() - started);
      }
      cache.save();
      return vectors;
    },
  };
  return embedder;
};

module.exports = { createEmbedder, embeddingText, EmbeddingCache, VERSION, DIM };
