"""Babepedia profile scraper with SSRF protection, About-section bio, full stats, and avatar caching."""

from __future__ import annotations

import asyncio
import copy
import io
import ipaddress
import re
import socket
from dataclasses import dataclass, field
from http.cookiejar import MozillaCookieJar
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import httpx
from bs4 import BeautifulSoup, NavigableString, Tag
from PIL import Image, ImageOps

try:
    from curl_cffi.requests import AsyncSession as CurlAsyncSession
except ImportError:  # pragma: no cover - optional fallback outside Docker
    CurlAsyncSession = None  # type: ignore[assignment]

from app.config import get_settings

ALLOWED_BABEPEDIA_HOSTS: frozenset[str] = frozenset(
    {"babepedia.com", "www.babepedia.com"}
)
MAX_HTML_BYTES = 5 * 1024 * 1024
MAX_AVATAR_BYTES = 10 * 1024 * 1024
MAX_REDIRECTS = 4
IMPERSONATE_PROFILES: Tuple[str, ...] = ("chrome", "safari")

REQUEST_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Upgrade-Insecure-Requests": "1",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
}

# Canonical key normalization for Babepedia personal info & physical stat labels
STAT_LABEL_MAP: Dict[str, str] = {
    "born": "birthdate",
    "birthday": "birthdate",
    "date of birth": "birthdate",
    "age": "age",
    "birthplace": "birthplace",
    "place of birth": "birthplace",
    "hometown": "birthplace",
    "nationality": "nationality",
    "country": "nationality",
    "ethnicity": "ethnicity",
    "profession": "profession",
    "occupation": "profession",
    "years active": "years_active",
    "active": "years_active",
    "career status": "career_status",
    "status": "career_status",
    "hair color": "hair_color",
    "hair": "hair_color",
    "eye color": "eye_color",
    "eyes": "eye_color",
    "height": "height",
    "weight": "weight",
    "measurements": "measurements",
    "bra/cup size": "bra_size",
    "bra size": "bra_size",
    "cup size": "bra_size",
    "boobs": "breast_type",
    "breasts": "breast_type",
    "breast type": "breast_type",
    "body type": "body_type",
    "build": "body_type",
    "tattoos": "tattoos",
    "piercings": "piercings",
    "shoe size": "shoe_size",
    "astrological sign": "astrological_sign",
}

IGNORED_STAT_KEYS: frozenset[str] = frozenset(
    {
        "aliases",
        "aka",
        "also known as",
        "official site",
        "official website",
        "website",
        "social media",
        "links",
        "follow",
    }
)


class BabepediaScraperError(Exception):
    """Raised when a Babepedia URL is invalid, blocked, or cannot be parsed."""


@dataclass
class ExtractedSocialLink:
    platform: str
    url: str
    handle: Optional[str] = None
    label: Optional[str] = None


@dataclass
class BabepediaPreviewData:
    babepedia_url: str
    name: str
    bio: Optional[str] = None
    avatar_url: Optional[str] = None
    aliases: List[str] = field(default_factory=list)
    metadata_json: Dict[str, str] = field(default_factory=dict)
    social_links: List[ExtractedSocialLink] = field(default_factory=list)


def _is_babepedia_host(hostname: str, allow_subdomains: bool = False) -> bool:
    host = hostname.lower().rstrip(".")
    if host in ALLOWED_BABEPEDIA_HOSTS:
        return True
    if allow_subdomains and host.endswith(".babepedia.com"):
        return True
    return False


def _validate_public_ip(hostname: str) -> None:
    """Resolve hostname and block loopback, private, link-local, or reserved IPs."""
    try:
        addr_info = socket.getaddrinfo(hostname, None)
    except socket.gaierror as exc:
        raise BabepediaScraperError(
            f"Could not resolve host '{hostname}'."
        ) from exc

    if not addr_info:
        raise BabepediaScraperError(f"Host '{hostname}' resolved to no addresses.")

    for entry in addr_info:
        ip_str = entry[4][0]
        try:
            ip_obj = ipaddress.ip_address(ip_str)
        except ValueError as exc:
            raise BabepediaScraperError("Invalid IP address resolved.") from exc

        if (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_reserved
            or ip_obj.is_multicast
            or ip_obj.is_unspecified
        ):
            raise BabepediaScraperError(
                "Blocked outbound request to a non-public network address."
            )


def validate_babepedia_url(raw_url: str, *, allow_subdomains: bool = False) -> str:
    cleaned = raw_url.strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https"):
        raise BabepediaScraperError("URL must start with https:// or http://.")
    if not parsed.hostname:
        raise BabepediaScraperError("URL is missing a valid hostname.")
    if not _is_babepedia_host(parsed.hostname, allow_subdomains=allow_subdomains):
        raise BabepediaScraperError(
            "Only babepedia.com profile URLs are permitted for Babepedia import."
        )
    _validate_public_ip(parsed.hostname)
    return cleaned


def _load_babepedia_cookies() -> Dict[str, str]:
    """Load any babepedia.com cookies (e.g. cf_clearance) from /config/cookies/other.txt or global.txt."""
    cookies: Dict[str, str] = {}
    try:
        cookies_dir = get_settings().cookies_dir
    except Exception:
        return cookies

    # Load global first, then 'other' so scope-specific cookies override global ones.
    for filename in ("global.txt", "other.txt"):
        cookie_path = cookies_dir / filename
        if not cookie_path.is_file():
            continue
        jar = MozillaCookieJar()
        try:
            jar.load(str(cookie_path), ignore_discard=True, ignore_expires=False)
        except Exception:
            continue
        for cookie in jar:
            domain = (cookie.domain or "").lstrip(".").lower()
            if domain == "babepedia.com" or domain.endswith(".babepedia.com"):
                if cookie.name and cookie.value is not None:
                    cookies[cookie.name] = cookie.value
    return cookies


def _is_cloudflare_challenge(status_code: int, body: bytes) -> bool:
    if status_code not in (403, 429, 503):
        return False
    sample = body[:4096].decode("utf-8", errors="ignore").lower()
    return (
        "just a moment" in sample
        or "cf-browser-verification" in sample
        or "challenge-platform" in sample
        or "attention required! | cloudflare" in sample
    )


async def _fetch_with_curl_cffi(
    start_url: str,
    *,
    max_bytes: int,
    allow_subdomains: bool,
    referer: Optional[str],
    cookies: Dict[str, str],
) -> Tuple[bytes, str]:
    """Fetch Babepedia using real browser TLS/HTTP2 impersonation via curl-cffi."""
    assert CurlAsyncSession is not None
    last_status = 403
    saw_http_block = False
    last_exc: Optional[Exception] = None

    for profile in IMPERSONATE_PROFILES:
        current_url = start_url
        headers: Dict[str, str] = {
            "Accept-Language": "en-US,en;q=0.9",
        }
        if referer:
            headers["Referer"] = referer

        try:
            async with CurlAsyncSession(
                impersonate=profile,
                timeout=15.0,
                headers=headers,
                cookies=cookies or None,
            ) as session:
                for _ in range(MAX_REDIRECTS + 1):
                    response = await session.get(current_url, allow_redirects=False)
                    status_code = int(response.status_code)

                    if status_code in (301, 302, 303, 307, 308):
                        location = response.headers.get("location")
                        if not location:
                            raise BabepediaScraperError(
                                "Redirect response missing Location."
                            )
                        next_url = urljoin(current_url, location)
                        current_url = await asyncio.to_thread(
                            validate_babepedia_url,
                            next_url,
                            allow_subdomains=allow_subdomains,
                        )
                        continue

                    body = response.content or b""
                    if status_code >= 400:
                        last_status = status_code
                        if status_code in (403, 429, 503) or _is_cloudflare_challenge(
                            status_code, body
                        ):
                            saw_http_block = True
                            break
                        raise BabepediaScraperError(
                            f"Babepedia returned HTTP {status_code}."
                        )

                    if len(body) > max_bytes:
                        raise BabepediaScraperError(
                            "Response exceeded maximum permitted size."
                        )

                    return body, current_url
                else:
                    raise BabepediaScraperError(
                        "Too many redirects while fetching Babepedia URL."
                    )
        except BabepediaScraperError:
            raise
        except Exception as exc:
            last_exc = exc
            continue

    if last_exc and not saw_http_block:
        raise BabepediaScraperError(
            f"Babepedia fetch failed ({last_exc}). "
            "You can switch to 'Paste Page HTML' to import this profile directly."
        )

    raise BabepediaScraperError(
        f"Babepedia returned HTTP {last_status} (Cloudflare bot protection). "
        "Switch to 'Paste Page HTML' or upload a browser cookies.txt (under Settings → Cookies → Other) containing your babepedia.com session."
    )


async def _fetch_with_httpx(
    start_url: str,
    *,
    max_bytes: int,
    allow_subdomains: bool,
    referer: Optional[str],
    cookies: Dict[str, str],
) -> Tuple[bytes, str]:
    current_url = start_url
    headers = dict(REQUEST_HEADERS)
    if referer:
        headers["Referer"] = referer

    async with httpx.AsyncClient(
        timeout=httpx.Timeout(15.0, connect=8.0),
        follow_redirects=False,
        headers=headers,
        cookies=cookies or None,
    ) as client:
        for _ in range(MAX_REDIRECTS + 1):
            async with client.stream("GET", current_url) as response:
                if response.status_code in (301, 302, 303, 307, 308):
                    location = response.headers.get("location")
                    if not location:
                        raise BabepediaScraperError("Redirect response missing Location.")
                    next_url = urljoin(current_url, location)
                    current_url = await asyncio.to_thread(
                        validate_babepedia_url,
                        next_url,
                        allow_subdomains=allow_subdomains,
                    )
                    continue

                if response.status_code >= 400:
                    raise BabepediaScraperError(
                        f"Babepedia returned HTTP {response.status_code}. "
                        "If Cloudflare blocked the automated fetch, paste the page HTML instead."
                    )

                chunks: List[bytes] = []
                total = 0
                async for chunk in response.aiter_bytes():
                    total += len(chunk)
                    if total > max_bytes:
                        raise BabepediaScraperError(
                            "Response exceeded maximum permitted size."
                        )
                    chunks.append(chunk)

                return b"".join(chunks), current_url

    raise BabepediaScraperError("Too many redirects while fetching Babepedia URL.")


async def _safe_fetch_bytes(
    url: str,
    *,
    max_bytes: int,
    allow_subdomains: bool = False,
    referer: Optional[str] = None,
) -> Tuple[bytes, str]:
    """Fetch URL with strict host allowlist, DNS SSRF checks, bounded redirects, and size cap."""
    validated_url = await asyncio.to_thread(
        validate_babepedia_url, url, allow_subdomains=allow_subdomains
    )
    cookies = await asyncio.to_thread(_load_babepedia_cookies)

    if CurlAsyncSession is not None:
        return await _fetch_with_curl_cffi(
            validated_url,
            max_bytes=max_bytes,
            allow_subdomains=allow_subdomains,
            referer=referer,
            cookies=cookies,
        )

    return await _fetch_with_httpx(
        validated_url,
        max_bytes=max_bytes,
        allow_subdomains=allow_subdomains,
        referer=referer,
        cookies=cookies,
    )


def _unwrap_outbound_url(raw_url: str) -> str:
    """Unwrap Babepedia/redirect wrapper URLs when the target URL is in a query param."""
    parsed = urlparse(raw_url.strip())
    if parsed.hostname and _is_babepedia_host(parsed.hostname, allow_subdomains=True):
        qs = parse_qs(parsed.query)
        for key in ("url", "u", "redirect", "target", "goto"):
            if key in qs and qs[key]:
                candidate = unquote(qs[key][0]).strip()
                if candidate.startswith(("http://", "https://")):
                    return candidate
    return raw_url.strip()


def classify_social_url(raw_url: str) -> Optional[ExtractedSocialLink]:
    """Classify an outbound URL into a Trove platform and extract its exact handle."""
    cleaned = _unwrap_outbound_url(raw_url)
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None

    host = parsed.netloc.lower().removeprefix("www.").removeprefix("m.")
    path = parsed.path.strip("/")
    segments = [unquote(seg).strip() for seg in path.split("/") if seg.strip()]

    if host == "babepedia.com" or host.endswith(".babepedia.com"):
        return None

    if host == "instagram.com":
        if not segments or segments[0].lower() in (
            "p",
            "reel",
            "reels",
            "explore",
            "stories",
            "accounts",
            "share",
        ):
            return None
        username = segments[0].lstrip("@")
        return ExtractedSocialLink(
            platform="instagram",
            url=f"https://www.instagram.com/{username}/",
            handle=f"@{username}",
            label="Instagram",
        )

    if host == "tiktok.com":
        if not segments or segments[0].lower() in ("discover", "explore", "tag", "music"):
            return None
        username = segments[0].lstrip("@")
        return ExtractedSocialLink(
            platform="tiktok",
            url=f"https://www.tiktok.com/@{username}",
            handle=f"@{username}",
            label="TikTok",
        )

    if host in ("twitter.com", "x.com"):
        if not segments or segments[0].lower() in (
            "intent",
            "share",
            "home",
            "search",
            "i",
            "hashtag",
            "login",
        ):
            return None
        username = segments[0].lstrip("@")
        return ExtractedSocialLink(
            platform="twitter",
            url=f"https://x.com/{username}",
            handle=f"@{username}",
            label="X / Twitter",
        )

    if host in ("reddit.com", "old.reddit.com", "new.reddit.com"):
        if len(segments) >= 2 and segments[0].lower() in ("r", "u", "user"):
            prefix = "r" if segments[0].lower() == "r" else "u"
            name_part = segments[1]
            handle = f"{prefix}/{name_part}"
            return ExtractedSocialLink(
                platform="reddit",
                url=f"https://www.reddit.com/{handle}",
                handle=handle,
                label="Reddit",
            )
        return None

    if host in ("linktr.ee", "beacons.ai", "allmylinks.com", "hoo.be", "solo.to"):
        if not segments:
            return None
        handle = f"{host}/{segments[0]}"
        label = "Linktree" if host == "linktr.ee" else host
        return ExtractedSocialLink(
            platform="other",
            url=f"https://{host}/{segments[0]}",
            handle=handle,
            label=label,
        )

    if host in ("onlyfans.com", "fansly.com", "threads.net", "youtube.com", "youtu.be"):
        if not segments or segments[0].lower() in ("watch", "shorts", "playlist"):
            return None
        handle = f"@{segments[0].lstrip('@')}"
        return ExtractedSocialLink(
            platform="other",
            url=f"https://{host}/{segments[0]}",
            handle=handle,
            label=host.split(".")[0].title(),
        )

    return None


def _clean_text(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _extract_value_without_label(container: Tag, label_el: Tag) -> str:
    """Safely extract text from a stat item excluding its label element and UI buttons."""
    clone = copy.copy(container)
    # Remove any matching label tags & edit buttons from the cloned node
    cloned_label = clone.find(label_el.name, attrs=label_el.attrs)
    if cloned_label is not None:
        cloned_label.decompose()
    for unwanted in clone.select("script, style, button, .edit, .editlink"):
        unwanted.decompose()
    return _clean_text(clone.get_text(" ")).lstrip(":-–— ").strip()


def _parse_aliases(soup: BeautifulSoup, primary_name: str) -> List[str]:
    aliases: List[str] = []
    seen = {primary_name.lower()}

    def add_candidate(raw: str) -> None:
        for part in re.split(r"[,;/|•\n]+", raw):
            cleaned = _clean_text(part).strip("\"'()")
            if (
                cleaned
                and len(cleaned) <= 80
                and cleaned.lower() not in seen
                and cleaned.lower() not in ("none", "n/a", "unknown", "-")
            ):
                seen.add(cleaned.lower())
                aliases.append(cleaned)

    aka_el = soup.select_one("#aka, .aka, #aliases")
    if aka_el:
        text = _clean_text(aka_el.get_text(" "))
        text = re.sub(
            r"^(also\s+known\s+as|aka|aliases)\s*:?\s*", "", text, flags=re.I
        )
        add_candidate(text)

    for li in soup.select("#biolist li, #personalinfo li, .info-list li"):
        label_el = li.select_one(".label, span.label, strong, b")
        if label_el and re.search(
            r"alias|aka|also known", label_el.get_text(" "), re.I
        ):
            val = _extract_value_without_label(li, label_el)
            add_candidate(val)

    return aliases


def _parse_metadata_stats(soup: BeautifulSoup) -> Dict[str, str]:
    """Extract Babepedia personal info, career, and physical stats with canonical keys."""
    stats: Dict[str, str] = {}

    def record_stat(raw_key: str, raw_val: str) -> None:
        cleaned_key = _clean_text(raw_key).rstrip(":").strip()
        cleaned_val = _clean_text(raw_val).strip()
        if not cleaned_key or not cleaned_val:
            return
        lower_key = cleaned_key.lower()
        if (
            lower_key in IGNORED_STAT_KEYS
            or cleaned_val.lower() in ("unknown", "n/a", "none", "-")
            or len(cleaned_key) > 48
            or len(cleaned_val) > 180
        ):
            return

        canonical_key = STAT_LABEL_MAP.get(
            lower_key, re.sub(r"[^a-z0-9]+", "_", lower_key).strip("_")
        )
        if canonical_key and canonical_key not in stats:
            stats[canonical_key] = cleaned_val

    for li in soup.select("#biolist li, #personalinfo li, .biolist li, .info-list li"):
        label_el = li.select_one(".label, span.label, strong, b")
        if label_el is not None:
            label_text = _clean_text(label_el.get_text(" "))
            val_text = _extract_value_without_label(li, label_el)
            record_stat(label_text, val_text)
        else:
            raw = _clean_text(li.get_text(" "))
            if ":" in raw:
                k, v = raw.split(":", 1)
                record_stat(k, v)

    # Also inspect table-based infobox rows if present
    for tr in soup.select("#personalinfo tr, #biolist tr, table.infobox tr"):
        cells = tr.find_all(["th", "td"])
        if len(cells) >= 2:
            record_stat(cells[0].get_text(" "), cells[1].get_text(" "))

    return stats


def _clean_bio_paragraph(text: str) -> str:
    cleaned = _clean_text(text)
    cleaned = re.sub(
        r"\s*(edit\s+bio|edit\s+about|read\s+more|show\s+less|report\s+error)\s*$",
        "",
        cleaned,
        flags=re.I,
    ).strip()
    return cleaned


def _parse_bio(soup: BeautifulSoup) -> Optional[str]:
    """Extract performer bio strictly from the Babepedia 'About' section."""
    # 1. Explicit About / Bio text containers
    for selector in (
        "#abouttext",
        "#about .text",
        "#about p",
        "#bioarea #biotext",
        "#biotext",
        ".biotext",
        ".about-text",
        "#bioarea p",
    ):
        matches = soup.select(selector)
        paragraphs: List[str] = []
        for el in matches:
            if not isinstance(el, Tag):
                continue
            # Avoid grabbing the personal stats list if nested inside #bioarea
            if el.find_parent(id="biolist") or el.find_parent(id="personalinfo"):
                continue
            text = _clean_bio_paragraph(el.get_text(" "))
            if len(text) >= 20 and text not in paragraphs:
                paragraphs.append(text)
        if paragraphs:
            return "\n\n".join(paragraphs)[:2500]

    # 2. Section headed by an "About ..." heading (h2 / h3 / h4 / div.heading)
    for heading in soup.select("h2, h3, h4, .heading, .section-title"):
        heading_text = _clean_text(heading.get_text(" "))
        if not re.match(r"^about\b", heading_text, flags=re.I):
            continue

        paragraphs: List[str] = []
        for sibling in heading.next_siblings:
            if isinstance(sibling, NavigableString):
                text = _clean_bio_paragraph(str(sibling))
                if len(text) >= 20:
                    paragraphs.append(text)
                continue
            if not isinstance(sibling, Tag):
                continue
            if sibling.name in ("h1", "h2", "h3", "h4", "hr"):
                break
            if sibling.get("id") in ("biolist", "personalinfo", "socialicons", "gallery"):
                break
            if sibling.name == "p":
                text = _clean_bio_paragraph(sibling.get_text(" "))
                if len(text) >= 20:
                    paragraphs.append(text)
            elif sibling.name in ("div", "section"):
                nested_ps = sibling.find_all("p")
                if nested_ps:
                    for p_el in nested_ps:
                        text = _clean_bio_paragraph(p_el.get_text(" "))
                        if len(text) >= 20:
                            paragraphs.append(text)
                else:
                    text = _clean_bio_paragraph(sibling.get_text(" "))
                    if len(text) >= 20:
                        paragraphs.append(text)
                if paragraphs:
                    break

        if paragraphs:
            return "\n\n".join(paragraphs)[:2500]

    return None


def _parse_avatar_url(soup: BeautifulSoup, page_url: str) -> Optional[str]:
    for selector in (
        "#profimg img",
        ".profimg img",
        "#profilepic img",
        "img.profimg",
        "meta[property='og:image']",
    ):
        el = soup.select_one(selector)
        if not isinstance(el, Tag):
            continue
        src = (
            el.get("content")
            if el.name == "meta"
            else (el.get("src") or el.get("data-src"))
        )
        if src and isinstance(src, str):
            absolute = urljoin(page_url, src.strip())
            parsed = urlparse(absolute)
            if parsed.scheme in ("http", "https") and parsed.hostname:
                if _is_babepedia_host(parsed.hostname, allow_subdomains=True):
                    return absolute
    return None


def _parse_social_links(soup: BeautifulSoup, page_url: str) -> List[ExtractedSocialLink]:
    seen_urls: set[str] = set()
    links: List[ExtractedSocialLink] = []

    priority_selectors = (
        "#socialicons a[href]",
        "#social a[href]",
        ".social a[href]",
        ".social-links a[href]",
        "#biolist a[href]",
        "#personalinfo a[href]",
        "#external a[href]",
        "a[rel~='nofollow'][href]",
        "a[href]",
    )

    for selector in priority_selectors:
        for anchor in soup.select(selector):
            href = anchor.get("href") or anchor.get("data-url")
            if not href or not isinstance(href, str):
                continue
            absolute = urljoin(page_url, href.strip())
            classified = classify_social_url(absolute)
            if classified is None:
                continue
            norm_key = classified.url.rstrip("/").lower()
            if norm_key not in seen_urls:
                seen_urls.add(norm_key)
                links.append(classified)

    return links


def parse_babepedia_html(html: str, page_url: str) -> BabepediaPreviewData:
    """Parse Babepedia HTML document into structured performer preview data."""
    try:
        soup = BeautifulSoup(html, "lxml")
    except Exception:
        soup = BeautifulSoup(html, "html.parser")

    name_el = soup.select_one("#babename, h1#babename, h1")
    name = _clean_text(name_el.get_text(" ")) if name_el else ""
    if not name:
        path_name = urlparse(page_url).path.rstrip("/").split("/")[-1]
        name = _clean_text(unquote(path_name).replace("_", " "))

    if not name:
        raise BabepediaScraperError(
            "Could not extract performer name from Babepedia page."
        )

    aliases = _parse_aliases(soup, name)
    metadata_json = _parse_metadata_stats(soup)
    bio = _parse_bio(soup)
    avatar_url = _parse_avatar_url(soup, page_url)
    social_links = _parse_social_links(soup, page_url)

    return BabepediaPreviewData(
        babepedia_url=page_url,
        name=name,
        bio=bio,
        avatar_url=avatar_url,
        aliases=aliases,
        metadata_json=metadata_json,
        social_links=social_links,
    )


async def fetch_babepedia_preview(url: str) -> BabepediaPreviewData:
    """Fetch and parse a Babepedia profile page into an editable preview payload."""
    raw_bytes, final_url = await _safe_fetch_bytes(
        url, max_bytes=MAX_HTML_BYTES, allow_subdomains=False
    )
    html = raw_bytes.decode("utf-8", errors="replace")
    return parse_babepedia_html(html, final_url)


def _save_webp_avatar(raw_bytes: bytes, dest_path: Path) -> None:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(io.BytesIO(raw_bytes)) as img:
        normalized = ImageOps.exif_transpose(img).convert("RGB")
        normalized.thumbnail((640, 640), Image.Resampling.LANCZOS)
        normalized.save(dest_path, format="WEBP", quality=85, method=4)


async def download_babepedia_avatar(
    avatar_url: str, performer_slug: str, referer_url: Optional[str] = None
) -> Optional[str]:
    """Download a Babepedia avatar safely and re-encode it as a WebP file in /config/thumbs/avatars."""
    if not avatar_url or not avatar_url.strip():
        return None

    safe_slug = (
        re.sub(r"[^a-z0-9_-]+", "-", performer_slug.lower()).strip("-") or "performer"
    )
    raw_bytes, _ = await _safe_fetch_bytes(
        avatar_url,
        max_bytes=MAX_AVATAR_BYTES,
        allow_subdomains=True,
        referer=referer_url,
    )

    settings = get_settings()
    rel_path = Path("avatars") / f"{safe_slug}.webp"
    dest_path = (settings.thumbs_dir / rel_path).resolve()
    thumbs_root = settings.thumbs_dir.resolve()
    if not dest_path.is_relative_to(thumbs_root):
        raise BabepediaScraperError("Invalid avatar destination path.")

    await asyncio.to_thread(_save_webp_avatar, raw_bytes, dest_path)
    return rel_path.as_posix()
