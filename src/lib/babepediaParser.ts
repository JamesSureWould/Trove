import {
  parseHeightCm,
  parseWeightKg,
  standardizeBirthdate,
  standardizeMeasurements,
  standardizeYearsActive,
} from '@/src/lib/performerStats';
import type {
  BabepediaPreviewResponse,
  BabepediaSocialLink,
} from '@/src/types/api';

const STAT_LABEL_MAP: Record<string, string> = {
  born: 'birthdate',
  birthday: 'birthdate',
  'date of birth': 'birthdate',
  age: 'age',
  birthplace: 'birthplace',
  'place of birth': 'birthplace',
  hometown: 'birthplace',
  nationality: 'nationality',
  country: 'nationality',
  ethnicity: 'ethnicity',
  profession: 'profession',
  professions: 'profession',
  occupation: 'profession',
  occupations: 'profession',
  'years active': 'years_active',
  active: 'years_active',
  'career status': 'career_status',
  status: 'career_status',
  sexuality: 'sexuality',
  'sexual orientation': 'sexuality',
  'hair color': 'hair_color',
  'hair colour': 'hair_color',
  hair: 'hair_color',
  'eye color': 'eye_color',
  'eye colour': 'eye_color',
  eyes: 'eye_color',
  height: 'height',
  weight: 'weight',
  measurements: 'measurements',
  'bra/cup size': 'bra_size',
  'bra size': 'bra_size',
  'cup size': 'bra_size',
  boobs: 'breast_type',
  breasts: 'breast_type',
  'breast type': 'breast_type',
  'body type': 'body_type',
  build: 'body_type',
  tattoos: 'tattoos',
  piercings: 'piercings',
  'shoe size': 'shoe_size',
  'astrological sign': 'astrological_sign',
  'zodiac sign': 'astrological_sign',
};

const IGNORED_STAT_KEYS = new Set([
  'aliases',
  'aka',
  'also known as',
  'official site',
  'official website',
  'website',
  'social media',
  'links',
  'follow',
  'solo',
  'performances',
]);

const SECTION_HEADING_RE =
  /^(personal|body|extra|biography|physical|measurements|stats)\b/i;

const PHOTO_SECTION_HEADING_RE =
  /\b(photos?|pictures?|gallery|galleries|uploaded\s+by\s+our\s+users|user\s+uploads?)\b/i;

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)(?:[?#].*)?$/i;

const EXCLUDED_GALLERY_PATH_RE =
  /(flag|icon|logo|badge|sprite|banner|button|star|rating|social|pixel|spacer|blank|loader|spinner|ad[-_/]|advert|avatar_default)/i;

const MAX_GALLERY_IMAGES = 60;

function cleanText(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim();
}

function cleanBioParagraph(raw: string | null | undefined): string {
  return cleanText(raw)
    .replace(/\s*(edit\s+bio|edit\s+about|read\s+more|show\s+less|report\s+error)\s*$/i, '')
    .trim();
}

function cleanStatValue(rawVal: string, canonicalKey: string): string {
  let val = cleanText(rawVal)
    .replace(/\b(show|hide)\s+conversions?\b/gi, '')
    .replace(/\s*\[?\s*edit\s*\]?\s*$/i, '')
    .replace(/^[:\-–—\s]+/, '')
    .trim();

  if (canonicalKey === 'birthdate') {
    return standardizeBirthdate(val);
  }
  if (canonicalKey === 'age') {
    const m = /\b(\d{2})\b/.exec(val);
    return m ? m[1] : '';
  }
  if (canonicalKey === 'height') {
    const cm = parseHeightCm(val);
    return cm !== null ? String(cm) : '';
  }
  if (canonicalKey === 'weight') {
    const kg = parseWeightKg(val);
    return kg !== null ? String(kg) : '';
  }
  if (canonicalKey === 'measurements') {
    return standardizeMeasurements(val);
  }
  if (canonicalKey === 'years_active') {
    return standardizeYearsActive(val);
  }

  if (canonicalKey === 'birthplace') {
    val = val.replace(/\s*\(#\d+\)\s*/gi, ' ').replace(/\s+,/g, ',').trim();
  }

  if (canonicalKey === 'nationality') {
    const parenOnly = /^\(([^()]+)\)$/.exec(val);
    if (parenOnly) {
      val = parenOnly[1].trim();
    }
  }

  return val.replace(/^[:\-–—\s]+/, '').replace(/\s+/g, ' ').trim();
}

function resolveAbsoluteUrl(href: string, baseUrl: string): string | null {
  try {
    const resolved = new URL(href.trim(), baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function unwrapOutboundUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (host === 'babepedia.com' || host.endsWith('.babepedia.com')) {
      for (const param of ['url', 'u', 'redirect', 'target', 'goto']) {
        const target = parsed.searchParams.get(param);
        if (target && /^https?:\/\//i.test(target.trim())) {
          return target.trim();
        }
      }
    }
  } catch {
    // Ignore malformed URL
  }
  return rawUrl;
}

function classifySocialUrl(rawUrl: string): BabepediaSocialLink | null {
  const unwrapped = unwrapOutboundUrl(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(unwrapped);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;

  const host = parsed.hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/^m\./, '');
  if (host === 'babepedia.com' || host.endsWith('.babepedia.com')) return null;

  const segments = parsed.pathname
    .split('/')
    .map((s) => {
      try {
        return decodeURIComponent(s).trim();
      } catch {
        return s.trim();
      }
    })
    .filter(Boolean);

  if (host === 'instagram.com') {
    if (
      !segments.length ||
      ['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'share'].includes(
        segments[0].toLowerCase()
      )
    ) {
      return null;
    }
    const username = segments[0].replace(/^@/, '');
    return {
      platform: 'instagram',
      url: `https://www.instagram.com/${username}/`,
      handle: `@${username}`,
      label: 'Instagram',
      auto_sync_enabled: true,
    };
  }

  if (host === 'tiktok.com') {
    if (
      !segments.length ||
      ['discover', 'explore', 'tag', 'music'].includes(segments[0].toLowerCase())
    ) {
      return null;
    }
    const username = segments[0].replace(/^@/, '');
    return {
      platform: 'tiktok',
      url: `https://www.tiktok.com/@${username}`,
      handle: `@${username}`,
      label: 'TikTok',
      auto_sync_enabled: true,
    };
  }

  if (host === 'twitter.com' || host === 'x.com') {
    if (
      !segments.length ||
      ['intent', 'share', 'home', 'search', 'i', 'hashtag', 'login'].includes(
        segments[0].toLowerCase()
      )
    ) {
      return null;
    }
    const username = segments[0].replace(/^@/, '');
    return {
      platform: 'twitter',
      url: `https://x.com/${username}`,
      handle: `@${username}`,
      label: 'X / Twitter',
      auto_sync_enabled: false,
    };
  }

  if (host === 'reddit.com' || host === 'old.reddit.com' || host === 'new.reddit.com') {
    if (segments.length >= 2 && ['r', 'u', 'user'].includes(segments[0].toLowerCase())) {
      const prefix = segments[0].toLowerCase() === 'r' ? 'r' : 'u';
      const handle = `${prefix}/${segments[1]}`;
      return {
        platform: 'reddit',
        url: `https://www.reddit.com/${handle}`,
        handle,
        label: 'Reddit',
        auto_sync_enabled: false,
      };
    }
    return null;
  }

  if (['linktr.ee', 'beacons.ai', 'allmylinks.com', 'hoo.be', 'solo.to'].includes(host)) {
    if (!segments.length) return null;
    return {
      platform: 'other',
      url: `https://${host}/${segments[0]}`,
      handle: `${host}/${segments[0]}`,
      label: host === 'linktr.ee' ? 'Linktree' : host,
      auto_sync_enabled: false,
    };
  }

  if (['onlyfans.com', 'fansly.com', 'threads.net', 'youtube.com', 'youtu.be'].includes(host)) {
    if (!segments.length || ['watch', 'shorts', 'playlist'].includes(segments[0].toLowerCase())) {
      return null;
    }
    const username = segments[0].replace(/^@/, '');
    const domainTitle = host.split('.')[0];
    return {
      platform: 'other',
      url: `https://${host}/${segments[0]}`,
      handle: `@${username}`,
      label: domainTitle.charAt(0).toUpperCase() + domainTitle.slice(1),
      auto_sync_enabled: false,
    };
  }

  return null;
}

function extractValueWithoutLabel(container: Element, labelEl: Element): string {
  const clone = container.cloneNode(true) as Element;
  const targetLabel = cleanText(labelEl.textContent);
  const candidates = clone.querySelectorAll('.label, span.label, span, strong, b, label');
  for (const cand of Array.from(candidates)) {
    if (cleanText(cand.textContent) === targetLabel) {
      cand.remove();
      break;
    }
  }
  clone
    .querySelectorAll('script, style, button, .edit, .editlink, .conversions, .conversion-toggle')
    .forEach((n) => n.remove());
  clone.querySelectorAll('a').forEach((a) => {
    if (/^(show|hide)\s+conversions?$/i.test(cleanText(a.textContent))) {
      a.remove();
    }
  });
  let val = cleanText(clone.textContent).replace(/^[:\-–—\s]+/, '').trim();
  if (!val) {
    const img = container.querySelector('img[alt], img[title]');
    if (img) {
      val = cleanText(img.getAttribute('alt') || img.getAttribute('title'));
    }
  }
  return val;
}

function isBabepediaHost(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return host === 'babepedia.com' || host.endsWith('.babepedia.com');
  } catch {
    return false;
  }
}

function upgradeThumbnailUrl(urlStr: string): string {
  return urlStr
    .replace(/(\/user-uploads\/[^?#]+?)_thumb(\.(?:jpe?g|png|webp))$/i, '$1$2')
    .replace(/(\/pics\/[^?#]+?)_thumb(\.(?:jpe?g|png|webp))$/i, '$1$2')
    .replace(/(\/galleries\/[^?#]+?)_thumb(\.(?:jpe?g|png|webp))$/i, '$1$2');
}

function isCandidateGalleryImage(
  urlStr: string,
  avatarNorm: string | null,
  requirePhotoPath: boolean
): boolean {
  if (!urlStr || !isBabepediaHost(urlStr)) return false;
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }
  const pathLower = parsed.pathname.toLowerCase();
  if (!IMAGE_EXT_RE.test(pathLower)) return false;
  if (EXCLUDED_GALLERY_PATH_RE.test(pathLower)) return false;

  const norm = `${parsed.origin}${parsed.pathname}`.toLowerCase();
  if (avatarNorm && norm === avatarNorm) return false;

  if (requirePhotoPath) {
    return (
      pathLower.includes('/user-uploads/') ||
      pathLower.includes('/pics/') ||
      pathLower.includes('/galleries/') ||
      pathLower.includes('/gallery/') ||
      pathLower.includes('/uploads/')
    );
  }
  return true;
}

function extractGalleryImages(
  doc: Document,
  pageUrl: string,
  avatarUrl: string | null
): string[] {
  let avatarNorm: string | null = null;
  if (avatarUrl) {
    try {
      const p = new URL(avatarUrl);
      avatarNorm = `${p.origin}${p.pathname}`.toLowerCase();
    } catch {
      avatarNorm = null;
    }
  }

  const results: string[] = [];
  const seen = new Set<string>();

  const pushCandidate = (rawUrl: string | null | undefined, requirePhotoPath: boolean) => {
    if (!rawUrl || results.length >= MAX_GALLERY_IMAGES) return;
    const abs = resolveAbsoluteUrl(rawUrl, pageUrl);
    if (!abs) return;
    const upgraded = upgradeThumbnailUrl(abs);
    if (!isCandidateGalleryImage(upgraded, avatarNorm, requirePhotoPath)) return;
    const key = upgraded.split('#')[0].split('?')[0].toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(upgraded);
  };

  const inspectContainer = (root: ParentNode, requirePhotoPath: boolean) => {
    root.querySelectorAll('a[href]').forEach((a) => {
      const href = a.getAttribute('href');
      if (href && IMAGE_EXT_RE.test(href)) {
        pushCandidate(href, requirePhotoPath);
      }
    });
    root.querySelectorAll('img').forEach((img) => {
      const parentA = img.closest('a[href]');
      const parentHref = parentA?.getAttribute('href');
      if (parentHref && IMAGE_EXT_RE.test(parentHref)) {
        pushCandidate(parentHref, requirePhotoPath);
        return;
      }
      const wAttr = Number(img.getAttribute('width') || 0);
      const hAttr = Number(img.getAttribute('height') || 0);
      if ((wAttr > 0 && wAttr < 90) || (hAttr > 0 && hAttr < 90)) return;
      const src =
        img.getAttribute('data-full') ||
        img.getAttribute('data-original') ||
        img.getAttribute('data-src') ||
        img.getAttribute('src');
      if (src) pushCandidate(src, requirePhotoPath);
    });
  };

  // Strategy 1: Known Babepedia gallery containers
  for (const sel of [
    '#gallery',
    '#useruploads',
    '#user-uploads',
    '#photos',
    '.gallery',
    '.user-uploads',
    '.profimg-gallery',
    '.photo-grid',
    '.thumbs',
  ]) {
    doc.querySelectorAll(sel).forEach((el) => inspectContainer(el, false));
  }

  // Strategy 2: Headings matching "<Name> Photos (Uploaded By Our Users)" or "Gallery"
  const headings = Array.from(doc.querySelectorAll('h1, h2, h3, h4, .heading, .section-title'));
  for (const heading of headings) {
    if (!PHOTO_SECTION_HEADING_RE.test(cleanText(heading.textContent))) continue;
    let sib = heading.nextElementSibling;
    let steps = 0;
    while (sib && steps < 12) {
      const tag = sib.tagName.toLowerCase();
      if (['h1', 'h2', 'h3', 'h4'].includes(tag)) break;
      inspectContainer(sib, false);
      sib = sib.nextElementSibling;
      steps += 1;
    }
  }

  // Strategy 3: Global scan for explicit Babepedia photo paths (/user-uploads/, /pics/, /galleries/)
  doc.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href');
    if (href && IMAGE_EXT_RE.test(href)) {
      pushCandidate(href, true);
    }
  });
  doc.querySelectorAll('img').forEach((img) => {
    if (img.closest('#profimg, .profimg, #profilepic, header, nav, footer')) return;
    const wAttr = Number(img.getAttribute('width') || 0);
    const hAttr = Number(img.getAttribute('height') || 0);
    if ((wAttr > 0 && wAttr < 90) || (hAttr > 0 && hAttr < 90)) return;
    const src =
      img.getAttribute('data-full') ||
      img.getAttribute('data-original') ||
      img.getAttribute('data-src') ||
      img.getAttribute('src');
    if (src) pushCandidate(src, true);
  });

  return results;
}

export function parseBabepediaHtmlClient(
  html: string,
  pageUrl: string
): BabepediaPreviewResponse {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  const nameEl = doc.querySelector('#babename, h1#babename, h1');
  let name = cleanText(nameEl?.textContent);
  if (!name) {
    try {
      const seg = new URL(pageUrl).pathname.split('/').filter(Boolean).pop() ?? '';
      name = cleanText(decodeURIComponent(seg).replace(/[_-]+/g, ' '));
    } catch {
      name = '';
    }
  }
  if (!name) {
    throw new Error('Could not find performer name in the pasted Babepedia HTML.');
  }

  // Aliases
  const aliases: string[] = [];
  const seenAliases = new Set<string>([name.toLowerCase()]);
  const pushAliases = (raw: string) => {
    for (const part of raw.split(/[,;/|•\n]+/)) {
      const cleaned = cleanText(part).replace(/^["'()]+|["'()]+$/g, '');
      if (
        cleaned &&
        cleaned.length <= 80 &&
        !seenAliases.has(cleaned.toLowerCase()) &&
        !['none', 'n/a', 'unknown', '-'].includes(cleaned.toLowerCase())
      ) {
        seenAliases.add(cleaned.toLowerCase());
        aliases.push(cleaned);
      }
    }
  };

  const akaEl = doc.querySelector('#aka, .aka, #aliases');
  if (akaEl) {
    pushAliases(
      cleanText(akaEl.textContent).replace(/^(also\s+known\s+as|aka|aliases)\s*:?\s*/i, '')
    );
  }

  // Stats (5-strategy extractor matching backend)
  const metadata_json: Record<string, string> = {};
  const recordStat = (rawKey: string, rawVal: string, strictKnown = false) => {
    const key = cleanText(rawKey).replace(/:$/, '').trim();
    if (!key || key.length > 48) return;
    const lowerKey = key.toLowerCase();
    if (IGNORED_STAT_KEYS.has(lowerKey)) return;

    const canonical =
      STAT_LABEL_MAP[lowerKey] ??
      (strictKnown ? '' : lowerKey.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
    if (!canonical) return;

    const val = cleanStatValue(rawVal, canonical);
    if (
      !val ||
      val.length > 220 ||
      ['unknown', 'n/a', 'none', '-'].includes(val.toLowerCase())
    ) {
      return;
    }
    if (!(canonical in metadata_json)) {
      metadata_json[canonical] = val;
    }
  };

  const parseBrLines = (el: Element, strictKnown = false): boolean => {
    if (!el.querySelector('br')) return false;
    const clone = el.cloneNode(true) as Element;
    clone
      .querySelectorAll('script, style, button, .edit, .editlink, .conversions, .conversion-toggle')
      .forEach((n) => n.remove());
    clone.querySelectorAll('a').forEach((a) => {
      if (/^(show|hide)\s+conversions?$/i.test(cleanText(a.textContent))) {
        a.remove();
      }
    });
    clone.querySelectorAll('br').forEach((br) => {
      br.replaceWith('\n');
    });
    let found = false;
    for (const line of (clone.textContent ?? '').split('\n')) {
      const cleanedLine = cleanText(line);
      const colonIdx = cleanedLine.indexOf(':');
      if (colonIdx <= 0 || colonIdx > 48 || cleanedLine.length > 280) continue;
      const beforeCount = Object.keys(metadata_json).length;
      const labelPart = cleanedLine.slice(0, colonIdx);
      const valPart = cleanedLine.slice(colonIdx + 1);
      if (/alias|aka|also known/i.test(labelPart)) {
        pushAliases(valPart);
      } else {
        recordStat(labelPart, valPart, strictKnown);
      }
      if (Object.keys(metadata_json).length > beforeCount) found = true;
    }
    return found;
  };

  const extractFromElement = (el: Element, strictKnown = false) => {
    if (el.querySelector('br') && parseBrLines(el, strictKnown)) {
      return;
    }

    const fullPreview = cleanText(el.textContent);
    let labelEl: Element | null = el.querySelector('.label, span.label, span.key, dt');
    if (!labelEl) {
      const cand = el.querySelector('strong, b, label');
      if (cand) {
        const candText = cleanText(cand.textContent);
        const candClean = candText.replace(/:$/, '').trim().toLowerCase();
        if (
          candText &&
          (candText.endsWith(':') ||
            candClean in STAT_LABEL_MAP ||
            fullPreview.toLowerCase().startsWith(`${candClean}:`))
        ) {
          labelEl = cand;
        }
      }
    }

    if (labelEl) {
      const labelText = cleanText(labelEl.textContent);
      const valText = extractValueWithoutLabel(el, labelEl);
      if (/alias|aka|also known/i.test(labelText)) {
        pushAliases(valText);
        return;
      }
      if (labelText && valText) {
        recordStat(labelText, valText, strictKnown);
        return;
      }
    }

    const clone = el.cloneNode(true) as Element;
    clone
      .querySelectorAll('script, style, button, .edit, .editlink, .conversions, .conversion-toggle')
      .forEach((n) => n.remove());
    clone.querySelectorAll('a').forEach((a) => {
      if (/^(show|hide)\s+conversions?$/i.test(cleanText(a.textContent))) {
        a.remove();
      }
    });
    const raw = cleanText(clone.textContent);
    const colonIdx = raw.indexOf(':');
    if (colonIdx > 0 && colonIdx <= 48) {
      const labelPart = raw.slice(0, colonIdx);
      let valPart = raw.slice(colonIdx + 1);
      if (!valPart.trim()) {
        const img = el.querySelector('img[alt], img[title]');
        if (img) valPart = cleanText(img.getAttribute('alt') || img.getAttribute('title'));
      }
      if (/alias|aka|also known/i.test(labelPart)) {
        pushAliases(valPart);
      } else {
        recordStat(labelPart, valPart, strictKnown);
      }
    }
  };

  // Strategy 1: Known biography & info list containers
  doc
    .querySelectorAll(
      '#biolist li, #personalinfo li, #biography li, #info li, .biolist li, .biography li, .info-list li, .info-grid li, .stats li, .personal-info li, .bio-section li, #biolist p, #biography p, #personalinfo p'
    )
    .forEach((el) => extractFromElement(el, false));

  // Strategy 2: Definition lists (<dl><dt>...</dt><dd>...</dd></dl>)
  doc.querySelectorAll('dl').forEach((dl) => {
    const children = Array.from(dl.children);
    for (let i = 0; i < children.length - 1; i += 1) {
      if (
        children[i].tagName.toLowerCase() === 'dt' &&
        children[i + 1].tagName.toLowerCase() === 'dd'
      ) {
        const labelText = cleanText(children[i].textContent);
        let valText = cleanText(children[i + 1].textContent);
        if (!valText) {
          const img = children[i + 1].querySelector('img[alt], img[title]');
          if (img) valText = cleanText(img.getAttribute('alt') || img.getAttribute('title'));
        }
        if (/alias|aka|also known/i.test(labelText)) {
          pushAliases(valText);
        } else {
          recordStat(labelText, valText, false);
        }
      }
    }
  });

  // Strategy 3: Section headings (Personal, Body, Performances, Extra, Biography, etc.)
  doc.querySelectorAll('h2, h3, h4, h5, .section-header, .bio-heading').forEach((heading) => {
    if (!SECTION_HEADING_RE.test(cleanText(heading.textContent))) return;
    let sib = heading.nextElementSibling;
    let steps = 0;
    while (sib && steps < 25) {
      const tag = sib.tagName.toLowerCase();
      if (['h1', 'h2', 'h3', 'h4', 'h5'].includes(tag)) break;
      if (tag === 'ul' || tag === 'ol') {
        sib.querySelectorAll('li').forEach((li) => extractFromElement(li, false));
      } else if (tag === 'dl') {
        const kids = Array.from(sib.children);
        for (let i = 0; i < kids.length - 1; i += 1) {
          if (kids[i].tagName.toLowerCase() === 'dt' && kids[i + 1].tagName.toLowerCase() === 'dd') {
            recordStat(kids[i].textContent ?? '', kids[i + 1].textContent ?? '', false);
          }
        }
      } else if (tag === 'p' || tag === 'li') {
        extractFromElement(sib, false);
      } else if (tag === 'div' || tag === 'section') {
        const innerItems = sib.querySelectorAll('li, p');
        if (innerItems.length > 0) {
          innerItems.forEach((item) => extractFromElement(item, false));
        } else if (sib.querySelectorAll('div').length === 0) {
          extractFromElement(sib, false);
        }
      }
      sib = sib.nextElementSibling;
      steps += 1;
    }
  });

  // Strategy 4: Infobox tables
  doc.querySelectorAll('#personalinfo tr, #biolist tr, #biography tr, table.infobox tr').forEach((tr) => {
    const cells = tr.querySelectorAll('th, td');
    if (cells.length >= 2) {
      recordStat(cells[0].textContent ?? '', cells[1].textContent ?? '', false);
    }
  });

  // Strategy 5: Universal known-label fallback scan
  doc.querySelectorAll('li, p, div').forEach((el) => {
    if (el.tagName.toLowerCase() === 'div' && el.querySelector('div, ul, ol, table, section')) {
      return;
    }
    if (el.querySelector('br')) {
      parseBrLines(el, true);
      return;
    }
    const text = cleanText(el.textContent);
    if (!text || text.length > 260) return;
    const colonIdx = text.indexOf(':');
    if (colonIdx <= 0 || colonIdx > 40) return;
    const candidateLabel = text.slice(0, colonIdx).trim().toLowerCase();
    if (candidateLabel in STAT_LABEL_MAP) {
      extractFromElement(el, true);
    }
  });

  // Bio strictly from the "About" section
  let bio: string | null = null;
  const aboutSelectors = [
    '#abouttext',
    '#about .text',
    '#about p',
    '#bioarea #biotext',
    '#biotext',
    '.biotext',
    '.about-text',
    '#bioarea p',
  ];
  for (const selector of aboutSelectors) {
    const paragraphs: string[] = [];
    doc.querySelectorAll(selector).forEach((el) => {
      if (el.closest('#biolist, #personalinfo')) return;
      const text = cleanBioParagraph(el.textContent);
      if (text.length >= 20 && !paragraphs.includes(text)) {
        paragraphs.push(text);
      }
    });
    if (paragraphs.length) {
      bio = paragraphs.join('\n\n').slice(0, 2500);
      break;
    }
  }

  if (!bio) {
    const headings = Array.from(
      doc.querySelectorAll('h2, h3, h4, .heading, .section-title')
    );
    for (const heading of headings) {
      if (!/^about\b/i.test(cleanText(heading.textContent))) continue;
      const paragraphs: string[] = [];
      let node: ChildNode | null = heading.nextSibling;
      while (node) {
        if (node.nodeType === Node.TEXT_NODE) {
          const text = cleanBioParagraph(node.textContent);
          if (text.length >= 20) paragraphs.push(text);
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as Element;
          const tag = el.tagName.toLowerCase();
          if (['h1', 'h2', 'h3', 'h4', 'hr'].includes(tag)) break;
          if (['biolist', 'personalinfo', 'socialicons', 'gallery'].includes(el.id)) break;
          if (tag === 'p') {
            const text = cleanBioParagraph(el.textContent);
            if (text.length >= 20) paragraphs.push(text);
          } else if (tag === 'div' || tag === 'section') {
            const ps = Array.from(el.querySelectorAll('p'));
            if (ps.length) {
              ps.forEach((p) => {
                const text = cleanBioParagraph(p.textContent);
                if (text.length >= 20) paragraphs.push(text);
              });
            } else {
              const text = cleanBioParagraph(el.textContent);
              if (text.length >= 20) paragraphs.push(text);
            }
            if (paragraphs.length) break;
          }
        }
        node = node.nextSibling;
      }
      if (paragraphs.length) {
        bio = paragraphs.join('\n\n').slice(0, 2500);
        break;
      }
    }
  }

  // Avatar URL
  let avatar_url: string | null = null;
  for (const selector of [
    '#profimg img',
    '.profimg img',
    '#profilepic img',
    'img.profimg',
    "meta[property='og:image']",
  ]) {
    const el = doc.querySelector(selector);
    if (!el) continue;
    const rawSrc =
      el.tagName.toLowerCase() === 'meta'
        ? el.getAttribute('content')
        : el.getAttribute('src') || el.getAttribute('data-src');
    if (rawSrc) {
      const abs = resolveAbsoluteUrl(rawSrc, pageUrl);
      if (abs) {
        avatar_url = abs;
        break;
      }
    }
  }

  // Gallery images
  const gallery_images = extractGalleryImages(doc, pageUrl, avatar_url);

  // Social links
  const seenUrls = new Set<string>();
  const social_links: BabepediaSocialLink[] = [];
  for (const selector of [
    '#socialicons a[href]',
    '#social a[href]',
    '.social a[href]',
    '.social-links a[href]',
    '#biolist a[href]',
    '#personalinfo a[href]',
    '#external a[href]',
    "a[rel~='nofollow'][href]",
    'a[href]',
  ]) {
    doc.querySelectorAll(selector).forEach((anchor) => {
      const rawHref = anchor.getAttribute('href') || anchor.getAttribute('data-url');
      if (!rawHref) return;
      const abs = resolveAbsoluteUrl(rawHref, pageUrl);
      if (!abs) return;
      const classified = classifySocialUrl(abs);
      if (!classified) return;
      const key = classified.url.replace(/\/+$/, '').toLowerCase();
      if (!seenUrls.has(key)) {
        seenUrls.add(key);
        social_links.push(classified);
      }
    });
  }

  return {
    babepedia_url: pageUrl,
    name,
    bio,
    avatar_url,
    aliases,
    metadata_json,
    social_links,
    gallery_images,
  };
}
