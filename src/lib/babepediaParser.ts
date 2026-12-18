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
  occupation: 'profession',
  'years active': 'years_active',
  active: 'years_active',
  'career status': 'career_status',
  status: 'career_status',
  'hair color': 'hair_color',
  hair: 'hair_color',
  'eye color': 'eye_color',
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
]);

function cleanText(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim();
}

function cleanBioParagraph(raw: string | null | undefined): string {
  return cleanText(raw)
    .replace(/\s*(edit\s+bio|edit\s+about|read\s+more|show\s+less|report\s+error)\s*$/i, '')
    .trim();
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
  const cloneLabel = clone.querySelector('.label, span.label, strong, b');
  if (cloneLabel && cleanText(cloneLabel.textContent) === cleanText(labelEl.textContent)) {
    cloneLabel.remove();
  }
  clone.querySelectorAll('script, style, button, .edit, .editlink').forEach((n) => n.remove());
  return cleanText(clone.textContent).replace(/^[:\-–—\s]+/, '').trim();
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

  // Stats
  const metadata_json: Record<string, string> = {};
  const recordStat = (rawKey: string, rawVal: string) => {
    const key = cleanText(rawKey).replace(/:$/, '').trim();
    const val = cleanText(rawVal).trim();
    if (!key || !val) return;
    const lowerKey = key.toLowerCase();
    if (
      IGNORED_STAT_KEYS.has(lowerKey) ||
      ['unknown', 'n/a', 'none', '-'].includes(val.toLowerCase()) ||
      key.length > 48 ||
      val.length > 180
    ) {
      return;
    }
    const canonical =
      STAT_LABEL_MAP[lowerKey] ??
      lowerKey.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    if (canonical && !(canonical in metadata_json)) {
      metadata_json[canonical] = val;
    }
  };

  doc.querySelectorAll('#biolist li, #personalinfo li, .biolist li, .info-list li').forEach((li) => {
    const labelEl = li.querySelector('.label, span.label, strong, b');
    if (labelEl) {
      const labelText = cleanText(labelEl.textContent);
      const valText = extractValueWithoutLabel(li, labelEl);
      if (/alias|aka|also known/i.test(labelText)) {
        pushAliases(valText);
      } else {
        recordStat(labelText, valText);
      }
    } else {
      const raw = cleanText(li.textContent);
      const colonIdx = raw.indexOf(':');
      if (colonIdx > 0) {
        recordStat(raw.slice(0, colonIdx), raw.slice(colonIdx + 1));
      }
    }
  });

  doc.querySelectorAll('#personalinfo tr, #biolist tr, table.infobox tr').forEach((tr) => {
    const cells = tr.querySelectorAll('th, td');
    if (cells.length >= 2) {
      recordStat(cells[0].textContent ?? '', cells[1].textContent ?? '');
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
  };
}
