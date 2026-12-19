import type { PlatformType, PostedDateSource } from '@/src/types/api';

export interface BirthdateParts {
  year: number;
  month: number | null;
  day: number | null;
}

export interface AgeAtPostingResult {
  exact: boolean;
  minAge: number;
  maxAge: number;
  /** Short badge text such as "23" or "~22–23" */
  shortLabel: string;
  /** Filter value for age: query, e.g. "23" or "22-23" */
  filterValue: string;
  /** Natural-language Inspector sentence */
  sentence: (performerName: string | null | undefined) => string;
}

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

export function parseBirthdateParts(
  raw: string | number | boolean | null | undefined
): BirthdateParts | null {
  if (raw == null || typeof raw === 'boolean') return null;
  const text = String(raw).replace(/\s+/g, ' ').trim();
  if (!text) return null;

  // US MM/DD/YYYY
  let m = /\b(\d{1,2})\/(\d{1,2})\/((?:19|20)\d{2})\b/.exec(text);
  if (m) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    const year = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }

  // ISO YYYY-MM-DD
  m = /\b((?:19|20)\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(text);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }

  // "30th of June 2002"
  m = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]+),?\s+((?:19|20)\d{2})\b/i.exec(
    text
  );
  if (m) {
    const day = Number(m[1]);
    const month = MONTH_MAP[m[2].toLowerCase()];
    const year = Number(m[3]);
    if (month && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }

  // "June 30, 2002"
  m = /\b([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+((?:19|20)\d{2})\b/i.exec(
    text
  );
  if (m) {
    const month = MONTH_MAP[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = Number(m[3]);
    if (month && day >= 1 && day <= 31) {
      return { year, month, day };
    }
  }

  // MM/YYYY, YYYY-MM, or "June 2002"
  m = /\b(\d{1,2})\/((?:19|20)\d{2})\b/.exec(text);
  if (m) {
    const month = Number(m[1]);
    const year = Number(m[2]);
    if (month >= 1 && month <= 12) return { year, month, day: null };
  }

  m = /\b((?:19|20)\d{2})-(\d{1,2})\b/.exec(text);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (month >= 1 && month <= 12) return { year, month, day: null };
  }

  m = /\b([A-Za-z]+),?\s+((?:19|20)\d{2})\b/i.exec(text);
  if (m) {
    const month = MONTH_MAP[m[1].toLowerCase()];
    const year = Number(m[2]);
    if (month) return { year, month, day: null };
  }

  // YYYY
  m = /\b((?:19|20)\d{2})\b/.exec(text);
  if (m) {
    return { year: Number(m[1]), month: null, day: null };
  }

  return null;
}

export function computeAgeAtPosting(
  birthdate: string | number | boolean | null | undefined,
  postedAtIso: string | null | undefined
): AgeAtPostingResult | null {
  if (!postedAtIso) return null;
  const birth = parseBirthdateParts(birthdate);
  if (!birth) return null;

  const posted = new Date(postedAtIso);
  if (Number.isNaN(posted.getTime())) return null;

  const pYear = posted.getUTCFullYear();
  const pMonth = posted.getUTCMonth() + 1;
  const pDay = posted.getUTCDate();
  const diff = pYear - birth.year;

  let minAge: number;
  let maxAge: number;
  let exact = false;

  if (birth.month !== null && birth.day !== null) {
    const hadBirthday =
      pMonth > birth.month || (pMonth === birth.month && pDay >= birth.day);
    const age = hadBirthday ? diff : diff - 1;
    if (age < 10 || age > 120) return null;
    minAge = age;
    maxAge = age;
    exact = true;
  } else if (birth.month !== null) {
    if (pMonth > birth.month) {
      if (diff < 10 || diff > 120) return null;
      minAge = diff;
      maxAge = diff;
      exact = true;
    } else if (pMonth < birth.month) {
      const age = diff - 1;
      if (age < 10 || age > 120) return null;
      minAge = age;
      maxAge = age;
      exact = true;
    } else {
      const low = diff - 1;
      const high = diff;
      if (high < 10 || low > 120) return null;
      minAge = Math.max(0, low);
      maxAge = high;
    }
  } else {
    const low = diff - 1;
    const high = diff;
    if (high < 10 || low > 120) return null;
    minAge = Math.max(0, low);
    maxAge = high;
  }

  const shortLabel = exact ? `${minAge}` : `~${minAge}–${maxAge}`;
  const filterValue = exact ? String(minAge) : `${minAge}-${maxAge}`;

  return {
    exact,
    minAge,
    maxAge,
    shortLabel,
    filterValue,
    sentence: (performerName) => {
      const who = performerName?.trim() || 'Performer';
      if (exact) {
        return `${who} was ${minAge} when this was posted`;
      }
      return `${who} was ~${minAge}–${maxAge} when this was posted`;
    },
  };
}

export function formatPostedDateSource(
  source: PostedDateSource | null | undefined,
  platform: PlatformType | string
): string {
  const plat = platform.toLowerCase();
  const platName =
    plat === 'instagram'
      ? 'Instagram'
      : plat === 'tiktok'
        ? 'TikTok'
        : plat === 'twitter'
          ? 'X'
          : plat === 'reddit'
            ? 'Reddit'
            : null;

  if (source === 'exif') {
    return 'Camera EXIF';
  }
  if (source === 'platform_id') {
    return platName ? `${platName} post ID` : 'Platform post ID';
  }
  if (source === 'sidecar') {
    return platName ? `${platName} metadata` : 'Source metadata';
  }
  return platName ? `${platName} metadata` : 'Verified date';
}

export function formatPostedDateShort(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function getPostedYear(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.getUTCFullYear();
}
