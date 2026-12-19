import type { PlatformType } from '@/src/types/api';

export type UnitSystem = 'metric' | 'imperial';

export interface StatFieldDefinition {
  key: string;
  label: string;
  placeholder: string;
}

export const PROFILE_CAREER_FIELDS: StatFieldDefinition[] = [
  { key: 'age', label: 'Age', placeholder: 'e.g. 24' },
  { key: 'birthdate', label: 'Born', placeholder: 'MM/DD/YYYY or YYYY' },
  { key: 'birthplace', label: 'Birthplace', placeholder: 'e.g. Florida, United States' },
  { key: 'nationality', label: 'Nationality', placeholder: 'e.g. American' },
  { key: 'ethnicity', label: 'Ethnicity', placeholder: 'e.g. Latin' },
  { key: 'profession', label: 'Profession', placeholder: 'e.g. Model' },
  { key: 'sexuality', label: 'Sexuality', placeholder: 'e.g. Bisexual' },
  { key: 'years_active', label: 'Years Active', placeholder: 'e.g. 2017–Present' },
  { key: 'career_status', label: 'Status', placeholder: 'e.g. Active' },
];

export const PHYSICAL_STATS_FIELDS: StatFieldDefinition[] = [
  { key: 'height', label: 'Height (cm)', placeholder: 'e.g. 157' },
  { key: 'weight', label: 'Weight (kg)', placeholder: 'e.g. 58' },
  { key: 'measurements', label: 'Measurements', placeholder: 'e.g. 38-25-36' },
  { key: 'bra_size', label: 'Bra / Cup Size', placeholder: 'e.g. 30H' },
  { key: 'breast_type', label: 'Breast Type', placeholder: 'e.g. Real/Natural' },
  { key: 'body_type', label: 'Body Type', placeholder: 'e.g. Slim' },
  { key: 'hair_color', label: 'Hair Color', placeholder: 'e.g. Brown' },
  { key: 'eye_color', label: 'Eye Color', placeholder: 'e.g. Hazel' },
  { key: 'tattoos', label: 'Tattoos', placeholder: 'e.g. None / Small ankle' },
  { key: 'piercings', label: 'Piercings', placeholder: 'e.g. Ears, navel' },
];

export const HIDDEN_STAT_KEYS = new Set<string>(['performances', 'solo']);

export const KNOWN_STAT_KEYS = new Set<string>([
  ...PROFILE_CAREER_FIELDS.map((f) => f.key),
  ...PHYSICAL_STATS_FIELDS.map((f) => f.key),
]);

const LABEL_BY_KEY = new Map<string, string>(
  [...PROFILE_CAREER_FIELDS, ...PHYSICAL_STATS_FIELDS].map((f) => [f.key, f.label])
);

const DISPLAY_LABEL_OVERRIDES: Record<string, string> = {
  height: 'Height',
  weight: 'Weight',
};

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function standardizeBirthdate(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return '';

  // ISO YYYY-MM-DD
  let m = /\b((?:19|20)\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(text);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${pad2(month)}/${pad2(day)}/${year}`;
    }
  }

  // US MM/DD/YYYY
  m = /\b(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})\b/.exec(text);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    const year = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${pad2(month)}/${pad2(day)}/${year}`;
    }
  }

  // "30th of June 2002" or "30 June 2002"
  m = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]+),?\s+((?:19|20)\d{2})\b/i.exec(text);
  if (m) {
    const day = Number(m[1]);
    const month = MONTH_MAP[m[2].toLowerCase()];
    const year = Number(m[3]);
    if (month && day >= 1 && day <= 31) {
      return `${pad2(month)}/${pad2(day)}/${year}`;
    }
  }

  // "June 30, 2002" or "Jun 30th 2002"
  m = /\b([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+((?:19|20)\d{2})\b/i.exec(text);
  if (m) {
    const month = MONTH_MAP[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = Number(m[3]);
    if (month && day >= 1 && day <= 31) {
      return `${pad2(month)}/${pad2(day)}/${year}`;
    }
  }

  // Month + Year: "June 2002" or "06/2002" or "2002-06"
  m = /\b([A-Za-z]+),?\s+((?:19|20)\d{2})\b/i.exec(text);
  if (m) {
    const month = MONTH_MAP[m[1].toLowerCase()];
    const year = Number(m[2]);
    if (month) return `${pad2(month)}/${year}`;
  }

  m = /\b(\d{1,2})\/((?:19|20)\d{2})\b/.exec(text);
  if (m) {
    const month = Number(m[1]);
    const year = Number(m[2]);
    if (month >= 1 && month <= 12) return `${pad2(month)}/${year}`;
  }

  m = /\b((?:19|20)\d{2})-(\d{1,2})\b/.exec(text);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (month >= 1 && month <= 12) return `${pad2(month)}/${year}`;
  }

  // Year only: "2002"
  m = /\b((?:19|20)\d{2})\b/.exec(text);
  if (m) return m[1];

  return '';
}

export function parseHeightCm(raw: string): number | null {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return null;

  let m = /\b(\d{2,3}(?:\.\d+)?)\s*cm\b/i.exec(text);
  if (m) {
    const cm = Math.round(Number(m[1]));
    if (cm >= 90 && cm <= 250) return cm;
  }

  m = /\b(1\.\d{1,2}|2\.\d{1,2})\s*m\b/i.exec(text);
  if (m) {
    const cm = Math.round(Number(m[1]) * 100);
    if (cm >= 90 && cm <= 250) return cm;
  }

  m = /\b([3-7])\s*(?:'|′|ft\.?)\s*(\d{1,2}(?:\.\d+)?)?\s*(?:"|″|in\.?)?/i.exec(text);
  if (m) {
    const feet = Number(m[1]);
    const inches = m[2] ? Number(m[2]) : 0;
    if (inches >= 0 && inches < 12) {
      const cm = Math.round((feet * 12 + inches) * 2.54);
      if (cm >= 90 && cm <= 250) return cm;
    }
  }

  m = /^(\d{3}(?:\.\d+)?)$/.exec(text);
  if (m) {
    const cm = Math.round(Number(m[1]));
    if (cm >= 90 && cm <= 250) return cm;
  }

  return null;
}

export function parseWeightKg(raw: string): number | null {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return null;

  let m = /\b(\d{2,3}(?:\.\d+)?)\s*kg\b/i.exec(text);
  if (m) {
    const kg = Math.round(Number(m[1]));
    if (kg >= 30 && kg <= 250) return kg;
  }

  m = /\b(\d{2,3}(?:\.\d+)?)\s*(?:lbs?|pounds?)\b/i.exec(text);
  if (m) {
    const kg = Math.round(Number(m[1]) * 0.45359237);
    if (kg >= 30 && kg <= 250) return kg;
  }

  m = /^(\d{2,3}(?:\.\d+)?)$/.exec(text);
  if (m) {
    const kg = Math.round(Number(m[1]));
    if (kg >= 30 && kg <= 250) return kg;
  }

  return null;
}

export function standardizeMeasurements(raw: string): string {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const m = /\b(\d{2,3})\s*[-–—/]\s*(\d{2,3})\s*[-–—/]\s*(\d{2,3})\b/.exec(text);
  if (m) {
    return `${Number(m[1])}-${Number(m[2])}-${Number(m[3])}`;
  }
  return '';
}

export function standardizeYearsActive(raw: string): string {
  const text = raw
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const range = /\b((?:19|20)\d{2})\s*[-–—to]+\s*((?:19|20)\d{2}|present)\b/i.exec(text);
  if (range) {
    const end = range[2].toLowerCase() === 'present' ? 'Present' : range[2];
    return `${range[1]}–${end}`;
  }
  const single = /\b((?:19|20)\d{2})\b/.exec(text);
  if (single) return single[1];
  return text;
}

export function normalizeStatForStorage(key: string, rawVal: string): string {
  const trimmed = rawVal.replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';

  switch (key) {
    case 'birthdate': {
      const std = standardizeBirthdate(trimmed);
      return std || trimmed;
    }
    case 'age': {
      const m = /\b(\d{2})\b/.exec(trimmed);
      return m ? m[1] : trimmed;
    }
    case 'height': {
      const cm = parseHeightCm(trimmed);
      return cm !== null ? String(cm) : trimmed;
    }
    case 'weight': {
      const kg = parseWeightKg(trimmed);
      return kg !== null ? String(kg) : trimmed;
    }
    case 'measurements': {
      const std = standardizeMeasurements(trimmed);
      return std || trimmed;
    }
    case 'years_active':
      return standardizeYearsActive(trimmed);
    default:
      return trimmed;
  }
}

export function formatPerformerStatValue(
  key: string,
  rawValue: string | number | boolean | null | undefined,
  unitSystem: UnitSystem
): string {
  if (rawValue === null || rawValue === undefined) return '';
  const text = String(rawValue).trim();
  if (!text) return '';

  if (key === 'birthdate') {
    const std = standardizeBirthdate(text);
    return std || text;
  }

  if (key === 'age') {
    const m = /\b(\d{2})\b/.exec(text);
    return m ? m[1] : text;
  }

  if (key === 'height') {
    const cm = parseHeightCm(text);
    if (cm === null) return text;
    if (unitSystem === 'metric') {
      return `${cm} cm`;
    }
    const totalInches = Math.round(cm / 2.54);
    const feet = Math.floor(totalInches / 12);
    const inches = totalInches % 12;
    return `${feet}'${inches}"`;
  }

  if (key === 'weight') {
    const kg = parseWeightKg(text);
    if (kg === null) return text;
    if (unitSystem === 'metric') {
      return `${kg} kg`;
    }
    const lbs = Math.round(kg * 2.20462262);
    return `${lbs} lbs`;
  }

  if (key === 'measurements') {
    const std = standardizeMeasurements(text);
    if (!std) return text;
    const [a, b, c] = std.split('-').map(Number);
    const isCm = a >= 55;
    if (unitSystem === 'metric') {
      if (isCm) return `${a}-${b}-${c} cm`;
      return `${Math.round(a * 2.54)}-${Math.round(b * 2.54)}-${Math.round(c * 2.54)} cm`;
    }
    if (!isCm) return `${a}-${b}-${c}"`;
    return `${Math.round(a / 2.54)}-${Math.round(b / 2.54)}-${Math.round(c / 2.54)}"`;
  }

  if (key === 'years_active') {
    return standardizeYearsActive(text);
  }

  return text;
}

export function getStatDisplayLabel(key: string): string {
  if (key in DISPLAY_LABEL_OVERRIDES) return DISPLAY_LABEL_OVERRIDES[key];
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
