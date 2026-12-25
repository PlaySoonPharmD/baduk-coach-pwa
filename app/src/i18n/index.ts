import { en, type I18nKey } from './en';
import { ko } from './ko';
import type { BilingualText, Lang } from '../types';

export type { I18nKey };

export const dictionaries = { en, ko } as const;

export function t(lang: Lang, key: I18nKey): string {
  return dictionaries[lang][key];
}

export function pickText(lang: Lang, text: BilingualText): string {
  return lang === 'ko' ? text.ko : text.en;
}
