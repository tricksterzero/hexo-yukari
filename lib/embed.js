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
const ROUNDING_SCALE = 1e5; // ベクトルの値を小数点以下5桁に丸める
const REVISION = 1; // 入力の作り方や丸め方など、下の VERSION に含まれないものを変えたら上げる
// キャッシュの鍵に含め、古いベクトルを使わないようにする
const VERSION = `${MODEL}|${TOKENIZER}|${DTYPE}|${MAX_TOKENS}|${REVISION}`;

/**
 * 意味ベクトルに渡す文章。タイトルと、stripMarkup でコード・HTML・画像・URL などを取り除いた本文。見出しや強調の記号は残る。
 * @param {string} title
 * @param {string} content Markdown
 */
const embeddingText = (title, content) => `${title || ''}\n${stripMarkup(content).replace(/\s+/g, ' ').trim()}`;

const keyOf = (text) => crypto.createHash('sha256').update(`${VERSION}\n${text}`).digest('hex');

const isVector = (value) => Array.isArray(value) && value.length === DIM && value.every(Number.isFinite);

// isVector でない数値の配列の、正しくない点
const vectorProblem = (vector) => (vector.length === DIM ? 'non-finite value' : `length ${vector.length}, expected ${DIM}`);

// 警告に書く、キャッシュの読み書きに失敗した理由
const reasonOf = (err) => err.code || String(err.message).split('\n')[0];

// キャッシュのファイルを読む。無いか、VERSION が違えば空。読めないか壊れていれば、警告して空にする
const readEntries = (file, warn) => {
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (json.version === VERSION && json.entries && typeof json.entries === 'object') {
      return new Map(Object.entries(json.entries));
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      warn('yukari: ベクトルのキャッシュ %s を読み込めないため、すべて計算し直します(%s)', file, reasonOf(err));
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
    this.dirty = false;
  }

  /** 形の正しいベクトルだけを返す。壊れた値は無いものとして計算し直させる */
  get(text) {
    const vector = this.entries.get(keyOf(text));
    return isVector(vector) ? vector : undefined;
  }

  set(text, vector) {
    this.entries.set(keyOf(text), vector);
    this.dirty = true;
  }

  /**
   * 渡した文章以外(削除・変更された記事)のベクトルを捨てて保存する。
   * 保存に失敗したら例外を投げる。渡した文章のベクトルは残り、次の save でもう一度保存する
   * @param {string[]} texts 今回の生成で使ったすべての文章
   */
  save(texts) {
    if (!Array.isArray(texts)) throw new Error(`texts must be an array: ${texts}`);
    const keep = new Set(texts.map((text) => keyOf(text)));
    for (const key of this.entries.keys()) {
      if (!keep.has(key)) {
        this.entries.delete(key);
        this.dirty = true;
      }
    }
    if (!this.dirty) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    // 書き込みの途中で止まっても壊れたファイルが残らないよう、一時ファイルに書いてから置き換える
    const temp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify({ version: VERSION, entries: Object.fromEntries(this.entries) }));
      fs.renameSync(temp, this.file);
    } catch (err) {
      fs.rmSync(temp, { force: true });
      throw err;
    }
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
  return Array.from(v, (x) => Math.round((x / norm) * ROUNDING_SCALE) / ROUNDING_SCALE);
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
      if (!isVector(vector)) throw new Error(`unexpected embedding (${vectorProblem(vector)})`);
      vectors[i] = vector;
      cache.set(texts[i], vector);
    }
  };

  // 保存できなくても、計算したベクトルはその生成で使えるので、警告だけにする
  const saveCache = (texts) => {
    try {
      cache.save(texts);
    } catch (err) {
      warn('yukari: ベクトルのキャッシュ %s を保存できないため、保存せずに続けます(%s)', cache.file, reasonOf(err));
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
      const vectors = texts.map((t) => cache.get(t));
      const missing = vectors.filter((v) => !v).length;
      if (missing) {
        await loader.ready(); // 下の計測に、最初のモデルの読み込みを含めない
        const started = Date.now();
        embedder.device = await loader.run((model) => fillMissing(model, texts, vectors));
        log.info('yukari: %d posts embedded on %s, %d ms', missing, embedder.device, Date.now() - started);
      }
      saveCache(texts);
      return vectors;
    },
  };
  return embedder;
};

module.exports = { createEmbedder, embeddingText, EmbeddingCache, VERSION, DIM };
