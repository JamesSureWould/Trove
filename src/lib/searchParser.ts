import { computeAgeAtPosting, getPostedYear } from '@/src/lib/postedDate';
import type { MediaItem, Performer } from '@/src/types/api';

export interface ParsedSearchToken {
  raw: string;
  negated: boolean;
  namespace: string | null;
  value: string;
}

/**
 * Tokenize a query string while preserving quoted values such as:
 *   performer:"Clara Vance" platform:instagram -sub:spam rating:>=4
 */
export function tokenizeSearchQuery(rawQuery: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inQuotes: '"' | "'" | null = null;

  for (let i = 0; i < rawQuery.length; i += 1) {
    const ch = rawQuery[i];
    if (inQuotes) {
      if (ch === inQuotes) {
        inQuotes = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inQuotes = ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }

    current += ch;
  }

  if (current) {
    tokens.push(current);
  }

  return tokens;
}

export function parseSearchTokens(rawQuery: string): ParsedSearchToken[] {
  return tokenizeSearchQuery(rawQuery)
    .filter(Boolean)
    .map((raw) => {
      const negated = raw.startsWith('-') && raw.length > 1;
      const expr = negated ? raw.slice(1) : raw;
      const colonIdx = expr.indexOf(':');
      if (colonIdx > 0) {
        return {
          raw,
          negated,
          namespace: expr.slice(0, colonIdx).toLowerCase(),
          value: expr.slice(colonIdx + 1).trim(),
        };
      }
      return {
        raw,
        negated,
        namespace: null,
        value: expr,
      };
    });
}

function compareNumeric(actual: number, op: string, target: number): boolean {
  switch (op) {
    case '>=':
      return actual >= target;
    case '<=':
      return actual <= target;
    case '>':
      return actual > target;
    case '<':
      return actual < target;
    default:
      return actual === target;
  }
}

/**
 * Evaluate a MediaItem against Trove's power-user search syntax.
 * Mirrors backend/app/services/search_parser.py for 1:1 parity in preview mode.
 */
export function matchesSearchQuery(
  item: MediaItem,
  rawQuery: string,
  performersById?: Map<number, Performer>
): boolean {
  const tokens = tokenizeSearchQuery(rawQuery);
  if (tokens.length === 0) return true;

  const performer = performersById?.get(item.performer_id);

  for (const token of tokens) {
    if (!token) continue;
    const negated = token.startsWith('-') && token.length > 1;
    const expr = (negated ? token.slice(1) : token).toLowerCase();
    if (!expr) continue;

    let matched = false;

    const ratingMatch = expr.match(/^rating:(>=|<=|>|<|=)?([0-5])$/);
    const dimMatch = expr.match(/^(width|height):(>=|<=|>|<|=)?(\d{1,5})$/);
    const yearRangeMatch = expr.match(/^year:((?:19|20)\d{2})-((?:19|20)\d{2})$/);
    const yearOpMatch = expr.match(/^year:(>=|<=|>|<|=)?((?:19|20)\d{2})$/);
    const ageRangeMatch = expr.match(/^age:(\d{1,3})-(\d{1,3})$/);
    const ageOpMatch = expr.match(/^age:(>=|<=|>|<|=)?(\d{1,3})$/);

    if (ratingMatch) {
      const op = ratingMatch[1] || '=';
      const target = Number(ratingMatch[2]);
      matched = compareNumeric(item.rating, op, target);
    } else if (dimMatch) {
      const dim = dimMatch[1] === 'width' ? item.width : item.height;
      const op = dimMatch[2] || '=';
      const target = Number(dimMatch[3]);
      matched = dim != null && compareNumeric(dim, op, target);
    } else if (yearRangeMatch) {
      const yr = getPostedYear(item.original_posted_at);
      const y1 = Number(yearRangeMatch[1]);
      const y2 = Number(yearRangeMatch[2]);
      const lo = Math.min(y1, y2);
      const hi = Math.max(y1, y2);
      matched = yr !== null && yr >= lo && yr <= hi;
    } else if (yearOpMatch) {
      const yr = getPostedYear(item.original_posted_at);
      const op = yearOpMatch[1] || '=';
      const target = Number(yearOpMatch[2]);
      matched = yr !== null && compareNumeric(yr, op, target);
    } else if (ageRangeMatch) {
      const birth = item.performer_birthdate ?? performer?.metadata_json?.birthdate;
      const ageInfo = computeAgeAtPosting(birth, item.original_posted_at);
      const a1 = Number(ageRangeMatch[1]);
      const a2 = Number(ageRangeMatch[2]);
      const lo = Math.min(a1, a2);
      const hi = Math.max(a1, a2);
      matched = ageInfo !== null && ageInfo.maxAge >= lo && ageInfo.minAge <= hi;
    } else if (ageOpMatch) {
      const birth = item.performer_birthdate ?? performer?.metadata_json?.birthdate;
      const ageInfo = computeAgeAtPosting(birth, item.original_posted_at);
      const op = ageOpMatch[1] || '=';
      const target = Number(ageOpMatch[2]);
      if (ageInfo === null) {
        matched = false;
      } else if (op === '>=') {
        matched = ageInfo.maxAge >= target;
      } else if (op === '>') {
        matched = ageInfo.maxAge > target;
      } else if (op === '<=') {
        matched = ageInfo.minAge <= target;
      } else if (op === '<') {
        matched = ageInfo.minAge < target;
      } else {
        matched = ageInfo.minAge <= target && ageInfo.maxAge >= target;
      }
    } else if (expr.startsWith('performer:')) {
      const val = expr.slice('performer:'.length).replace(/_/g, ' ').trim();
      const slugNeedle = val.replace(/\s+/g, '-');
      if (val) {
        const nameMatch = (item.performer_name ?? '').toLowerCase().includes(val);
        const slugMatch = (item.performer_slug ?? '').toLowerCase().includes(slugNeedle);
        const aliasMatch =
          performer?.aliases.some((a) => a.toLowerCase().includes(val)) ?? false;
        matched = nameMatch || slugMatch || aliasMatch;
      } else {
        matched = true;
      }
    } else if (expr.startsWith('platform:')) {
      const val = expr.slice('platform:'.length).trim();
      matched =
        item.primary_platform.toLowerCase() === val ||
        item.provenance.some((p) => p.platform.toLowerCase() === val) ||
        item.tags.some((t) => t.toLowerCase() === `platform:${val}`);
    } else if (expr.startsWith('sub:')) {
      const cleanSub = expr
        .slice('sub:'.length)
        .replace(/^\/?r\//, '')
        .trim();
      matched =
        item.tags.some((t) => t.toLowerCase() === `sub:${cleanSub}`) ||
        item.provenance.some((p) => (p.subreddit ?? '').toLowerCase() === cleanSub);
    } else if (expr.startsWith('tag:')) {
      const val = expr.slice('tag:'.length).trim();
      matched = item.tags.some((t) => {
        const lower = t.toLowerCase();
        return lower === `tag:${val}` || lower === val;
      });
    } else if (expr.startsWith('type:')) {
      const val = expr.slice('type:'.length).trim();
      matched = val === 'image' || val === 'video' ? item.media_type === val : true;
    } else if (expr === 'has:date' || expr === 'is:dated' || expr === 'has:posted') {
      matched = Boolean(item.original_posted_at);
    } else if (expr === 'is:favorite' || expr === 'is:fav') {
      matched = item.is_favorite;
    } else if (expr === 'is:rated' || expr === 'has:rating') {
      matched = item.rating > 0;
    } else if (expr === 'merged:true' || expr === 'is:merged' || expr === 'has:merged') {
      matched = item.provenance.length > 1;
    } else if (expr === 'has:provenance') {
      matched = item.provenance.length > 0;
    } else if (expr === 'has:tags') {
      matched = item.tags.length > 0;
    } else if (expr.includes(':')) {
      matched = item.tags.some((t) => t.toLowerCase() === expr);
    } else {
      matched =
        item.tags.some((t) => t.toLowerCase().includes(expr)) ||
        (item.performer_name?.toLowerCase().includes(expr) ?? false) ||
        (item.performer_slug?.toLowerCase().includes(expr) ?? false) ||
        item.file_path.toLowerCase().includes(expr) ||
        item.provenance.some(
          (p) =>
            (p.post_title?.toLowerCase().includes(expr) ?? false) ||
            (p.post_caption?.toLowerCase().includes(expr) ?? false) ||
            (p.subreddit?.toLowerCase().includes(expr) ?? false)
        );
    }

    if (negated ? matched : !matched) {
      return false;
    }
  }

  return true;
}

export const SEARCH_SYNTAX_EXAMPLES: { query: string; label: string }[] = [
  {
    query: 'performer:clara year:2026 rating:>=4',
    label: 'High-rated 2026 posts for Clara',
  },
  {
    query: 'age:22-24 platform:instagram',
    label: 'Instagram posts from ages 22–24',
  },
  {
    query: 'platform:instagram -sub:spam is:favorite',
    label: 'Favorites on Instagram excluding r/spam',
  },
  {
    query: 'has:date year:>=2024 -type:video',
    label: 'Verified-date images from 2024 onward',
  },
];
