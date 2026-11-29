import { ACTIVE_STORY } from '../story/activeStory';

export type SubtitleWordEmphasis = 'normal' | 'hook-gold' | 'hook-alert';

const BASE_ALERT_WORDS = [
  'hah',
  'hilang',
  'menghilang',
  'dilebur',
  'kok',
  'bisa',
  'diserahkan',
  'sekecil',
  'cuma',
];

const BASE_GOLD_WORDS = [
  'peta',
  'tahun',
  'dimekarkan',
  'diresmikan',
  'diperluas',
  'kota',
  'kabupaten',
  'like',
  'follow',
  'komen',
  'daerahmu',
];

const ALERT_WORDS = new Set([
  ...BASE_ALERT_WORDS,
  ...(ACTIVE_STORY.hookAlertWords ?? []).map((w) => w.toLowerCase()),
]);

const GOLD_WORDS = new Set([
  ...BASE_GOLD_WORDS,
  ...(ACTIVE_STORY.hookGoldWords ?? []).map((w) => w.toLowerCase()),
]);

export function getSubtitleWordEmphasis(
  rawWord: string,
  eraIndex: number,
  sentenceIndex: number,
): SubtitleWordEmphasis {
  const clean = rawWord
    .toLowerCase()
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, '');

  if (!clean) return 'normal';

  // Handle hyphenated/em-dash tokens like "tahun—kok" or "sejarahnya!"
  const parts = clean.split(/[—–-]+/);
  for (const part of parts) {
    if (ALERT_WORDS.has(part)) return 'hook-alert';
  }
  for (const part of parts) {
    if (GOLD_WORDS.has(part)) return 'hook-gold';
  }

  // Emphasize opening greeting & mystery hook words in Era 1 Sentences 1–2
  if (eraIndex === 0 && sentenceIndex <= 1) {
    if (clean === 'tahukah' || clean === 'warga' || clean === 'joni' || clean === 'lum' || clean === 'lumpia') {
      return 'hook-gold';
    }
  }

  return 'normal';
}
