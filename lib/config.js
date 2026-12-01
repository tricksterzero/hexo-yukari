'use strict';

// _config.yml の yukari を検査して既定値で補う。型の違う値は警告して既定値に戻し、黙って別の動作にしない

const DEFAULTS = { enable: true, count: 5 };
const EMBEDDING_DEFAULTS = { enable: false, combine: false, device: 'cpu' };

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isMissing = (value) => value === undefined || value === null;

// 項目の値の条件と、警告に書く呼び方
const BOOLEAN = { isValid: (value) => typeof value === 'boolean', expected: ' true か false ' };
const COUNT = { isValid: (value) => Number.isInteger(value) && value >= 0, expected: '0以上の整数' };
const TEXT = { isValid: (value) => typeof value === 'string' && value !== '', expected: '文字列' };

// 1項目を読む。書いていなければ既定値、条件に合わなければ警告して既定値にする
const readItem = (value, type, name, fallback, warn) => {
  if (isMissing(value)) return fallback;
  if (type.isValid(value)) return value;
  warn('yukari: 設定 %s は%sで書いてください。%s で続けます', name, type.expected, fallback);
  return fallback;
};

// yukari.embedding を読む。true / false は enable だけを書いたものとして扱う
const readEmbedding = (raw, warn) => {
  if (isMissing(raw)) return { ...EMBEDDING_DEFAULTS };
  if (typeof raw === 'boolean') return { ...EMBEDDING_DEFAULTS, enable: raw };
  if (!isObject(raw)) {
    warn('yukari: 設定 yukari.embedding はオブジェクトで書いてください。意味ベクトルを使わずに続けます');
    return { ...EMBEDDING_DEFAULTS };
  }
  return {
    enable: readItem(raw.enable, BOOLEAN, 'yukari.embedding.enable', EMBEDDING_DEFAULTS.enable, warn),
    combine: readItem(raw.combine, BOOLEAN, 'yukari.embedding.combine', EMBEDDING_DEFAULTS.combine, warn),
    device: readItem(raw.device, TEXT, 'yukari.embedding.device', EMBEDDING_DEFAULTS.device, warn),
  };
};

/**
 * @param {unknown} raw hexo.config.yukari
 * @param {(format: string, ...args: unknown[]) => void} warn
 * @returns {{enable: boolean, count: number, embedding: {enable: boolean, combine: boolean, device: string}}}
 */
const normalizeConfig = (raw, warn) => {
  const config = { ...DEFAULTS, embedding: { ...EMBEDDING_DEFAULTS } };
  if (isMissing(raw)) return config;
  // yukari: false / true でプラグイン全体を切り替えられるようにする
  if (typeof raw === 'boolean') return { ...config, enable: raw };
  if (!isObject(raw)) {
    warn('yukari: 設定 yukari はオブジェクトで書いてください。既定の設定で続けます');
    return config;
  }

  return {
    enable: readItem(raw.enable, BOOLEAN, 'yukari.enable', DEFAULTS.enable, warn),
    count: readItem(raw.count, COUNT, 'yukari.count', DEFAULTS.count, warn),
    embedding: readEmbedding(raw.embedding, warn),
  };
};

module.exports = { normalizeConfig };
