import type { PlatformType } from '@/src/types/api';

export interface StatFieldDefinition {
  key: string;
  label: string;
  placeholder: string;
}

export const PROFILE_CAREER_FIELDS: StatFieldDefinition[] = [
  { key: 'age', label: 'Age', placeholder: 'e.g. 24 years old' },
  { key: 'birthdate', label: 'Born', placeholder: 'e.g. Jan 15, 1998' },
  { key: 'birthplace', label: 'Birthplace', placeholder: 'e.g. Milan, Italy' },
  { key: 'nationality', label: 'Nationality', placeholder: 'e.g. American' },
  { key: 'ethnicity', label: 'Ethnicity', placeholder: 'e.g. Caucasian' },
  { key: 'profession', label: 'Profession', placeholder: 'e.g. Model' },
  { key: 'sexuality', label: 'Sexuality', placeholder: 'e.g. Bisexual' },
  { key: 'years_active', label: 'Years Active', placeholder: 'e.g. 2020 - Present' },
  { key: 'career_status', label: 'Status', placeholder: 'e.g. Active' },
  { key: 'performances', label: 'Performances', placeholder: 'e.g. Solo / Implied' },
];

export const PHYSICAL_STATS_FIELDS: StatFieldDefinition[] = [
  { key: 'height', label: 'Height', placeholder: 'e.g. 5\'7" (170 cm)' },
  { key: 'weight', label: 'Weight', placeholder: 'e.g. 121 lbs (55 kg)' },
  { key: 'measurements', label: 'Measurements', placeholder: 'e.g. 34-24-36' },
  { key: 'bra_size', label: 'Bra / Cup Size', placeholder: 'e.g. 34C' },
  { key: 'breast_type', label: 'Breast Type', placeholder: 'e.g. Natural' },
  { key: 'body_type', label: 'Body Type', placeholder: 'e.g. Athletic / Slim' },
  { key: 'hair_color', label: 'Hair Color', placeholder: 'e.g. Brunette' },
  { key: 'eye_color', label: 'Eye Color', placeholder: 'e.g. Hazel' },
  { key: 'tattoos', label: 'Tattoos', placeholder: 'e.g. None / Small ankle' },
  { key: 'piercings', label: 'Piercings', placeholder: 'e.g. Ears, navel' },
];

export const KNOWN_STAT_KEYS = new Set<string>([
  ...PROFILE_CAREER_FIELDS.map((f) => f.key),
  ...PHYSICAL_STATS_FIELDS.map((f) => f.key),
]);

const LABEL_BY_KEY = new Map<string, string>(
  [...PROFILE_CAREER_FIELDS, ...PHYSICAL_STATS_FIELDS].map((f) => [f.key, f.label])
);

export function getStatDisplayLabel(key: string): string {
  const known = LABEL_BY_KEY.get(key);
  if (known) return known;
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function getSourceDisplayLabel(
  platform: PlatformType | string,
  url?: string | null
): string {
  if (url) {
    try {
      const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
      if (host === 'linktr.ee') return 'Linktree';
      if (host === 'beacons.ai') return 'Beacons';
      if (host === 'onlyfans.com') return 'OnlyFans';
      if (host === 'fansly.com') return 'Fansly';
      if (host === 'threads.net') return 'Threads';
      if (host === 'youtube.com' || host === 'youtu.be') return 'YouTube';
    } catch {
      // Fallback to platform label
    }
  }

  switch (platform.toLowerCase()) {
    case 'instagram':
      return 'Instagram';
    case 'tiktok':
      return 'TikTok';
    case 'twitter':
      return 'X / Twitter';
    case 'reddit':
      return 'Reddit';
    default:
      return 'Link';
  }
}
