import { stripTokenMarkers } from './token-format.js';

export const TARGET_LANGUAGES = Object.freeze([
  {
    id: 'zh-CN',
    label: '简体中文',
    badge: '中文',
    htmlLang: 'zh-CN',
    promptName: '简体中文（自然、地道的普通话书面语，使用规范简体字）',
  },
  {
    id: 'zh-TW',
    label: '繁體中文',
    badge: '中文',
    htmlLang: 'zh-TW',
    promptName: '繁體中文（自然、道地的臺灣書面語，使用繁體字與臺灣常用詞彙）',
  },
  {
    id: 'ja',
    label: '日本語',
    badge: '日本語',
    htmlLang: 'ja',
    promptName: '日本語（自然で読みやすい日本語。難しい漢語は避け、必要なら短い言い換えを添える）',
  },
  {
    id: 'ko',
    label: '한국어',
    badge: '한국어',
    htmlLang: 'ko',
    promptName: '한국어（자연스럽고 읽기 쉬운 한국어. 어려운 한자어는 쉬운 말로 풀어 쓴다）',
  },
  {
    id: 'en',
    label: 'English',
    badge: 'English',
    htmlLang: 'en',
    promptName: 'English (clear, natural, plain English that a middle-school student can follow)',
  },
]);

export function getTargetLanguage(id) {
  return TARGET_LANGUAGES.find((language) => language.id === id) || TARGET_LANGUAGES[0];
}

function countMatches(text, regex) {
  const matches = text.match(regex);
  return matches ? matches.length : 0;
}

export function countScripts(text) {
  const han = countMatches(text, /\p{Script=Han}/gu);
  const latin = countMatches(text, /\p{Script=Latin}/gu);
  const kana = countMatches(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  const hangul = countMatches(text, /\p{Script=Hangul}/gu);
  const cyrillic = countMatches(text, /\p{Script=Cyrillic}/gu);
  const arabic = countMatches(text, /\p{Script=Arabic}/gu);
  return { han, latin, kana, hangul, cyrillic, arabic };
}

/**
 * Decide whether a block is worth sending to the model.
 * The goal is to skip text that is already in the target language and
 * text with no letters at all (numbers, symbols, separators).
 */
export function shouldTranslateText(text, targetLanguage = 'zh-CN') {
  const source = stripTokenMarkers(String(text ?? ''));
  const letters = countMatches(source, /\p{L}/gu);
  if (letters === 0) return false;

  const scripts = countScripts(source);
  const base = String(targetLanguage || 'zh-CN').split('-')[0].toLowerCase();

  if (base === 'zh') {
    // Pure Chinese (or Chinese with a couple of Latin product names) is already readable.
    return !(scripts.kana === 0 && scripts.hangul === 0 && scripts.han / letters >= 0.8);
  }

  if (base === 'ja') {
    return !((scripts.han + scripts.kana) / letters >= 0.8);
  }

  if (base === 'ko') {
    return !((scripts.hangul + scripts.han) / letters >= 0.8);
  }

  if (base === 'en') {
    const nonLatin = letters - scripts.latin;
    const words = source.toLowerCase().match(/\b(the|and|is|are|to|of|in|for|you|with|this|that|it|on|as|be|or|by|from|at|not|can|will)\b/g);
    const englishHits = words ? words.length : 0;
    return !(scripts.latin / letters >= 0.85 && nonLatin === 0 && englishHits >= 1);
  }

  return true;
}
