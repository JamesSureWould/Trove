"""Babepedia profile scraper with SSRF protection, About-section bio, full stats, and avatar caching."""

from __future__ import annotations

import asyncio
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
MAX_GALLERY_IMAGE_BYTES = 20 * 1024 * 1024
MAX_GALLERY_IMAGES_PER_IMPORT = 60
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

# Canonical key normalization for Babepedia personal info, career & physical stat labels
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
    "professions": "profession",
    "occupation": "profession",
    "occupations": "profession",
    "years active": "years_active",
    "active": "years_active",
    "career status": "career_status",
    "status": "career_status",
    "sexuality": "sexuality",
    "sexual orientation": "sexuality",
    "hair color": "hair_color",
    "hair colour": "hair_color",
    "hair": "hair_color",
    "eye color": "eye_color",
    "eye colour": "eye_color",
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
    "zodiac sign": "astrological_sign",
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
        "solo",
        "performances",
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
    gallery_images: List[str] = field(default_factory=list)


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


def _clone_fragment(container: Tag) -> Tag:
    """Create an isolated copy of a BeautifulSoup Tag without mutating the parent DOM."""
    frag = BeautifulSoup(str(container), "html.parser")
    return frag.find(container.name) or frag


_MONTH_MAP: Dict[str, int] = {
    "jan": 1,
    "january": 1,
    "feb": 2,
    "february": 2,
    "mar": 3,
    "march": 3,
    "apr": 4,
    "april": 4,
    "may": 5,
    "jun": 6,
    "june": 6,
    "jul": 7,
    "july": 7,
    "aug": 8,
    "august": 8,
    "sep": 9,
    "sept": 9,
    "september": 9,
    "oct": 10,
    "october": 10,
    "nov": 11,
    "november": 11,
    "dec": 12,
    "december": 12,
}


def _standardize_birthdate(raw: str) -> str:
    """Standardize birthdate into MM/DD/YYYY, MM/YYYY, or YYYY; return '' if unparseable."""
    text = _clean_text(raw)
    if not text:
        return ""

    # ISO YYYY-MM-DD
    m = re.search(r"\b((?:19|20)\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b", text)
    if m:
        year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= month <= 12 and 1 <= day <= 31:
            return f"{month:02d}/{day:02d}/{year:04d}"

    # US MM/DD/YYYY
    m = re.search(r"\b(\d{1,2})/(\d{1,2})/((?:19|20)\d{2})\b", text)
    if m:
        month, day, year = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= month <= 12 and 1 <= day <= 31:
            return f"{month:02d}/{day:02d}/{year:04d}"

    # "30th of June 2002" or "30 June 2002"
    m = re.search(
        r"\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]+),?\s+((?:19|20)\d{2})\b",
        text,
        flags=re.I,
    )
    if m:
        day = int(m.group(1))
        month = _MONTH_MAP.get(m.group(2).lower())
        year = int(m.group(3))
        if month and 1 <= day <= 31:
            return f"{month:02d}/{day:02d}/{year:04d}"

    # "June 30, 2002" or "Jun 30th 2002"
    m = re.search(
        r"\b([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+((?:19|20)\d{2})\b",
        text,
        flags=re.I,
    )
    if m:
        month = _MONTH_MAP.get(m.group(1).lower())
        day = int(m.group(2))
        year = int(m.group(3))
        if month and 1 <= day <= 31:
            return f"{month:02d}/{day:02d}/{year:04d}"

    # Month + Year: "June 2002" or "06/2002" or "2002-06"
    m = re.search(r"\b([A-Za-z]+),?\s+((?:19|20)\d{2})\b", text, flags=re.I)
    if m:
        month = _MONTH_MAP.get(m.group(1).lower())
        year = int(m.group(2))
        if month:
            return f"{month:02d}/{year:04d}"

    m = re.search(r"\b(\d{1,2})/((?:19|20)\d{2})\b", text)
    if m:
        month, year = int(m.group(1)), int(m.group(2))
        if 1 <= month <= 12:
            return f"{month:02d}/{year:04d}"

    m = re.search(r"\b((?:19|20)\d{2})-(\d{1,2})\b", text)
    if m:
        year, month = int(m.group(1)), int(m.group(2))
        if 1 <= month <= 12:
            return f"{month:02d}/{year:04d}"

    # Year only: "2002"
    m = re.search(r"\b((?:19|20)\d{2})\b", text)
    if m:
        return m.group(1)

    return ""


def _standardize_height_cm(raw: str) -> str:
    """Extract canonical height in centimeters as a clean integer string (e.g. '157')."""
    text = _clean_text(raw)
    if not text:
        return ""

    # Explicit cm: "5'2\" (or 157 cm) (Petite)" -> "157"
    m = re.search(r"\b(\d{2,3}(?:\.\d+)?)\s*cm\b", text, flags=re.I)
    if m:
        cm = round(float(m.group(1)))
        if 90 <= cm <= 250:
            return str(cm)

    # Explicit meters: "1.72 m" -> "172"
    m = re.search(r"\b(1\.\d{1,2}|2\.\d{1,2})\s*m\b", text, flags=re.I)
    if m:
        cm = round(float(m.group(1)) * 100)
        if 90 <= cm <= 250:
            return str(cm)

    # Imperial feet/inches: "5'2\"" or "5 ft 2 in" -> "157"
    m = re.search(
        r"\b([3-7])\s*(?:'|′|ft\.?)\s*(\d{1,2}(?:\.\d+)?)?\s*(?:\"|″|in\.?)?",
        text,
        flags=re.I,
    )
    if m:
        feet = int(m.group(1))
        inches = float(m.group(2)) if m.group(2) else 0.0
        if 0 <= inches < 12:
            cm = round((feet * 12 + inches) * 2.54)
            if 90 <= cm <= 250:
                return str(cm)

    # Bare numeric cm: "157"
    m = re.fullmatch(r"(\d{3}(?:\.\d+)?)", text)
    if m:
        cm = round(float(m.group(1)))
        if 90 <= cm <= 250:
            return str(cm)

    return ""


def _standardize_weight_kg(raw: str) -> str:
    """Extract canonical weight in kilograms as a clean integer string (e.g. '58')."""
    text = _clean_text(raw)
    if not text:
        return ""

    # Explicit kg: "127 lbs (or 58 kg)" -> "58"
    m = re.search(r"\b(\d{2,3}(?:\.\d+)?)\s*kg\b", text, flags=re.I)
    if m:
        kg = round(float(m.group(1)))
        if 30 <= kg <= 250:
            return str(kg)

    # Explicit lbs: "127 lbs" -> "58"
    m = re.search(r"\b(\d{2,3}(?:\.\d+)?)\s*(?:lbs?|pounds?)\b", text, flags=re.I)
    if m:
        kg = round(float(m.group(1)) * 0.45359237)
        if 30 <= kg <= 250:
            return str(kg)

    # Bare numeric kg: "58"
    m = re.fullmatch(r"(\d{2,3}(?:\.\d+)?)", text)
    if m:
        kg = round(float(m.group(1)))
        if 30 <= kg <= 250:
            return str(kg)

    return ""


def _standardize_measurements(raw: str) -> str:
    """Normalize B-W-H measurements into clean 'A-B-C' (stripping '(B-W-H)', WHR, and noise)."""
    text = _clean_text(raw)
    if not text:
        return ""
    m = re.search(r"\b(\d{2,3})\s*[-–—/]\s*(\d{2,3})\s*[-–—/]\s*(\d{2,3})\b", text)
    if m:
        return f"{int(m.group(1))}-{int(m.group(2))}-{int(m.group(3))}"
    return ""


def _standardize_years_active(raw: str) -> str:
    """Strip Babepedia parenthetical commentary from years active (e.g. '2017–Present')."""
    text = re.sub(r"\s*\([^)]*\)", "", _clean_text(raw)).strip()
    if not text:
        return ""
    m = re.search(
        r"\b((?:19|20)\d{2})\s*[-–—to]+\s*((?:19|20)\d{2}|present)\b",
        text,
        flags=re.I,
    )
    if m:
        end = "Present" if m.group(2).lower() == "present" else m.group(2)
        return f"{m.group(1)}–{end}"
    m = re.search(r"\b((?:19|20)\d{2})\b", text)
    if m:
        return m.group(1)
    return text


def _clean_stat_value(canonical_key: str, raw_val: str, container: Optional[Tag] = None) -> str:
    """Normalize Babepedia stat values into standardized formats and strip UI noise."""
    val = _clean_text(raw_val).lstrip(":-–— ").strip()
    # Remove trailing Babepedia UI toggle text (e.g., "show conversions", "edit")
    val = re.sub(
        r"\s*\b(show\s+conversions|hide\s+conversions|convert|edit|report)\b\s*$",
        "",
        val,
        flags=re.I,
    ).strip()
    val = re.sub(r"\s*\(\s*edit\s*\)\s*$", "", val, flags=re.I).strip()

    if canonical_key == "birthdate":
        return _standardize_birthdate(val)

    if canonical_key == "age":
        m = re.search(r"\b(\d{2})\b", val)
        return m.group(1) if m else ""

    if canonical_key == "height":
        return _standardize_height_cm(val)

    if canonical_key == "weight":
        return _standardize_weight_kg(val)

    if canonical_key == "measurements":
        return _standardize_measurements(val)

    if canonical_key == "years_active":
        return _standardize_years_active(val)

    if canonical_key == "birthplace":
        # Remove rank suffixes like "(#249)"
        val = re.sub(r"\s*\(#\d+\)\s*", " ", val).strip()
        val = re.sub(r"\s+,", ",", val)

    if canonical_key == "nationality":
        # Handle flag image + "(American)" -> "American" or flag img alt/title fallback
        paren_only = re.fullmatch(r"\(([^()]{2,48})\)", val)
        if paren_only:
            val = paren_only.group(1).strip()
        elif not val and container is not None:
            flag_img = container.find("img")
            if flag_img:
                alt = _clean_text(
                    str(flag_img.get("alt") or flag_img.get("title") or "")
                )
                if alt:
                    val = alt

    # Fix spacing before punctuation produced by get_text(" ")
    val = re.sub(r"\s+([,.;:])", r"\1", val)
    val = re.sub(r"\(\s+", "(", val)
    val = re.sub(r"\s+\)", ")", val)
    return _clean_text(val)


def _extract_value_without_label(container: Tag, label_el: Tag) -> str:
    """Safely extract text from a stat item excluding its label element and UI buttons."""
    clone = _clone_fragment(container)
    label_target_text = _clean_text(label_el.get_text(" "))
    for candidate in clone.find_all(label_el.name):
        if _clean_text(candidate.get_text(" ")) == label_target_text:
            candidate.decompose()
            break
    for unwanted in clone.select(
        "script, style, button, .edit, .editlink, .conv, .conversion, .conversions"
    ):
        unwanted.decompose()
    for link in clone.find_all("a"):
        link_text = _clean_text(link.get_text(" ")).lower()
        if link_text in ("show conversions", "hide conversions", "edit", "convert"):
            link.decompose()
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

    for li in soup.select("#biolist li, #personalinfo li, #biography li, .info-list li"):
        label_el = li.select_one(".label, span.label, strong, b")
        if label_el and re.search(
            r"alias|aka|also known", label_el.get_text(" "), re.I
        ):
            val = _extract_value_without_label(li, label_el)
            add_candidate(val)

    return aliases


def _parse_metadata_stats(soup: BeautifulSoup) -> Dict[str, str]:
    """Extract Babepedia Personal, Body, Performances, and Extra stats across all layout revisions."""
    stats: Dict[str, str] = {}

    def record_stat(
        raw_key: str,
        raw_val: str,
        container: Optional[Tag] = None,
        *,
        require_known: bool = False,
    ) -> None:
        cleaned_key = _clean_text(raw_key).rstrip(":").strip()
        if not cleaned_key or len(cleaned_key) > 48:
            return
        lower_key = cleaned_key.lower()
        if lower_key in IGNORED_STAT_KEYS:
            return
        if require_known and lower_key not in STAT_LABEL_MAP:
            return

        canonical_key = STAT_LABEL_MAP.get(
            lower_key, re.sub(r"[^a-z0-9]+", "_", lower_key).strip("_")
        )
        if not canonical_key or canonical_key in stats:
            return

        cleaned_val = _clean_stat_value(canonical_key, raw_val, container)
        if (
            not cleaned_val
            or cleaned_val.lower() in ("unknown", "n/a", "none", "-")
            or len(cleaned_val) > 220
        ):
            return

        stats[canonical_key] = cleaned_val

    def parse_br_lines(el: Tag, *, require_known: bool = False) -> bool:
        if not el.find("br"):
            return False
        clone = _clone_fragment(el)
        for unwanted in clone.select(
            "script, style, button, .edit, .editlink, .conv, .conversion, .conversions"
        ):
            unwanted.decompose()
        for link in clone.find_all("a"):
            if _clean_text(link.get_text(" ")).lower() in (
                "show conversions",
                "hide conversions",
                "edit",
                "convert",
            ):
                link.decompose()
        for br in clone.find_all("br"):
            br.replace_with("\n")
        found_any = False
        for line in clone.get_text(" ").splitlines():
            cleaned_line = _clean_text(line)
            if ":" not in cleaned_line or len(cleaned_line) > 280:
                continue
            k, v = cleaned_line.split(":", 1)
            before_count = len(stats)
            record_stat(k, v, container=el, require_known=require_known)
            if len(stats) > before_count:
                found_any = True
        return found_any

    def parse_row_element(el: Tag, *, require_known: bool = False) -> None:
        if el.find("br") and len(el.find_all("br")) >= 1:
            if parse_br_lines(el, require_known=require_known):
                return

        full_preview = _clean_text(el.get_text(" "))
        label_el = el.select_one(".label, span.label, span.key, dt")
        if label_el is None:
            candidate_bold = el.select_one("strong, b")
            if candidate_bold is not None:
                cand_text = _clean_text(candidate_bold.get_text(" "))
                cand_clean = cand_text.rstrip(":").strip().lower()
                if cand_text and (
                    cand_text.endswith(":")
                    or cand_clean in STAT_LABEL_MAP
                    or full_preview.lower().startswith(f"{cand_clean}:")
                ):
                    label_el = candidate_bold

        if label_el is not None:
            label_text = _clean_text(label_el.get_text(" "))
            if label_text:
                val_text = _extract_value_without_label(el, label_el)
                record_stat(
                    label_text,
                    val_text,
                    container=el,
                    require_known=require_known,
                )
                return

        clone = _clone_fragment(el)
        for unwanted in clone.select(
            "script, style, button, .edit, .editlink, .conv, .conversion, .conversions"
        ):
            unwanted.decompose()
        for link in clone.find_all("a"):
            if _clean_text(link.get_text(" ")).lower() in (
                "show conversions",
                "hide conversions",
                "edit",
                "convert",
            ):
                link.decompose()

        raw = _clean_text(clone.get_text(" "))
        if ":" in raw and len(raw) <= 280:
            k, v = raw.split(":", 1)
            record_stat(k, v, container=el, require_known=require_known)

    # 1. Explicit Babepedia info/biography containers (legacy + current layouts)
    container_selectors = (
        "#biolist li",
        "#personalinfo li",
        "#biography li",
        "#info li",
        ".biolist li",
        ".info-list li",
        ".bio-list li",
        ".biography li",
        ".info-grid > div",
        "#personalinfo p",
        "#biography p",
        "#info p",
        "ul.info li",
    )
    for el in soup.select(", ".join(container_selectors)):
        if isinstance(el, Tag):
            parse_row_element(el, require_known=False)

    # 2. Definition lists (<dl><dt>Label</dt><dd>Value</dd></dl>)
    for dl in soup.select("dl"):
        dts = dl.find_all("dt", recursive=False)
        dds = dl.find_all("dd", recursive=False)
        for dt, dd in zip(dts, dds):
            record_stat(dt.get_text(" "), dd.get_text(" "), container=dd)

    # 3. Section headings matching Babepedia's Biography sidebar ("Personal", "Body", "Extra")
    stat_heading_re = re.compile(
        r"^(personal|body|physical|measurements|extra|biography|stats)\b",
        flags=re.I,
    )
    for heading in soup.select("h2, h3, h4, h5, .heading, .section-title, .subheader"):
        heading_text = _clean_text(heading.get_text(" "))
        if not stat_heading_re.search(heading_text):
            continue
        for sibling in heading.next_siblings:
            if not isinstance(sibling, Tag):
                continue
            if sibling.name in ("h1", "h2", "h3", "h4", "h5", "hr"):
                break
            if sibling.name in ("ul", "ol"):
                for li in sibling.find_all("li", recursive=False):
                    parse_row_element(li, require_known=False)
            elif sibling.name in ("p", "li"):
                parse_row_element(sibling, require_known=False)
            elif sibling.name == "div":
                nested_items = sibling.find_all(["li", "p", "div"], recursive=True)
                leaf_items = [
                    node
                    for node in nested_items
                    if not node.find(["li", "p", "ul", "ol"])
                ]
                if leaf_items:
                    for item in leaf_items:
                        parse_row_element(item, require_known=False)
                else:
                    parse_row_element(sibling, require_known=False)

    # 4. Table-based infobox rows if present
    for tr in soup.select("#personalinfo tr, #biolist tr, #biography tr, table.infobox tr"):
        cells = tr.find_all(["th", "td"])
        if len(cells) >= 2:
            record_stat(cells[0].get_text(" "), cells[1].get_text(" "), container=cells[1])

    # 5. Universal known-label fallback scan across all compact <li>, <p>, and leaf <div> elements
    # Guarantees extraction even if Babepedia changes all container IDs/classes.
    for el in soup.find_all(["li", "p", "div"]):
        if not isinstance(el, Tag):
            continue
        if el.name == "div" and el.find(["div", "ul", "ol", "table", "p"]):
            continue
        if el.find("br"):
            parse_br_lines(el, require_known=True)
            continue
        raw_preview = el.get_text(" ", strip=True)
        if ":" not in raw_preview or len(raw_preview) > 280:
            continue
        parse_row_element(el, require_known=True)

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


_GALLERY_IMAGE_EXT_RE = re.compile(r"\.(?:jpe?g|png|webp)(?:\?|$)", flags=re.I)
_NON_GALLERY_PATH_RE = re.compile(
    r"(?:/flags?/|/icons?/|/static/|/assets/|logo|banner|sprite|favicon|placeholder|rating|star|social|button|avatar-default|gravatar)",
    flags=re.I,
)


def _is_valid_babepedia_photo_url(raw_url: str, page_url: str) -> Optional[str]:
    if not raw_url or not isinstance(raw_url, str):
        return None
    cleaned = raw_url.strip()
    if not cleaned or cleaned.startswith("data:"):
        return None
    absolute = urljoin(page_url, cleaned)
    parsed = urlparse(absolute)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    if not _is_babepedia_host(parsed.hostname, allow_subdomains=True):
        return None
    if not _GALLERY_IMAGE_EXT_RE.search(parsed.path):
        return None
    if _NON_GALLERY_PATH_RE.search(parsed.path):
        return None
    return absolute


def _upgrade_thumb_url(url: str) -> str:
    """Convert common Babepedia thumbnail URLs into full-resolution paths when possible."""
    upgraded = re.sub(r"/thumbs?/", "/", url, flags=re.I)
    upgraded = re.sub(r"_thumb(?=\.[a-z0-9]+(?:\?|$))", "", upgraded, flags=re.I)
    return upgraded


def _parse_gallery_images(
    soup: BeautifulSoup,
    page_url: str,
    avatar_url: Optional[str] = None,
) -> List[str]:
    """Extract full-resolution profile gallery & user-uploaded photo URLs from Babepedia HTML."""
    results: List[str] = []
    seen: set[str] = set()

    def add_url(raw: Optional[str], *, upgrade_thumb: bool = False) -> None:
        if not raw:
            return
        valid = _is_valid_babepedia_photo_url(raw, page_url)
        if not valid:
            return
        if upgrade_thumb:
            valid = _upgrade_thumb_url(valid)
        norm = valid.lower()
        if norm in seen:
            return
        seen.add(norm)
        results.append(valid)

    # 1. Explicit gallery containers and anchors inside them
    gallery_selectors = (
        "#gallery a[href]",
        ".gallery a[href]",
        "#useruploads a[href]",
        ".useruploads a[href]",
        "#photos a[href]",
        ".photos a[href]",
        ".thumbs a[href]",
        ".thumb a[href]",
        ".thumbnail a[href]",
        "#profimg a[href]",
        "a.img[href]",
        "a[rel~='lightbox'][href]",
        "a[data-fancybox][href]",
        "a[href*='/user-uploads/']",
        "a[href*='/pics/']",
        "a[href*='/galleries/']",
    )
    for anchor in soup.select(", ".join(gallery_selectors)):
        href = anchor.get("href") or anchor.get("data-full") or anchor.get("data-src")
        add_url(str(href) if href else None, upgrade_thumb=False)

    # 2. Sections headed by "<Name> Photos", "Uploaded By Our Users", or "Gallery"
    photo_heading_re = re.compile(
        r"(photos|uploaded\s+by\s+our\s+users|gallery|pictures)",
        flags=re.I,
    )
    for heading in soup.select("h2, h3, h4, .heading, .section-title"):
        if not photo_heading_re.search(_clean_text(heading.get_text(" "))):
            continue
        for sibling in heading.next_siblings:
            if not isinstance(sibling, Tag):
                continue
            if sibling.name in ("h1", "h2", "h3", "hr"):
                break
            for anchor in sibling.find_all("a", href=True):
                add_url(str(anchor.get("href")), upgrade_thumb=False)
            for img in sibling.find_all("img"):
                # Prefer wrapping anchor href if present
                parent_a = img.find_parent("a", href=True)
                if parent_a and _is_valid_babepedia_photo_url(
                    str(parent_a.get("href")), page_url
                ):
                    add_url(str(parent_a.get("href")), upgrade_thumb=False)
                else:
                    raw_src = (
                        img.get("data-full")
                        or img.get("data-original")
                        or img.get("data-src")
                        or img.get("src")
                    )
                    add_url(str(raw_src) if raw_src else None, upgrade_thumb=True)

    # 3. Fallback: <img> inside gallery containers if no wrapping <a> was found
    for img in soup.select(
        "#gallery img, .gallery img, #useruploads img, .useruploads img, #photos img, .photos img, .thumbs img"
    ):
        raw_src = (
            img.get("data-full")
            or img.get("data-original")
            or img.get("data-src")
            or img.get("src")
        )
        add_url(str(raw_src) if raw_src else None, upgrade_thumb=True)

    # 4. Also include the main profile photo if it is a full image and not already listed
    if avatar_url and not results:
        add_url(avatar_url, upgrade_thumb=True)

    return results[:MAX_GALLERY_IMAGES_PER_IMPORT]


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
    gallery_images = _parse_gallery_images(soup, page_url, avatar_url)

    return BabepediaPreviewData(
        babepedia_url=page_url,
        name=name,
        bio=bio,
        avatar_url=avatar_url,
        aliases=aliases,
        metadata_json=metadata_json,
        social_links=social_links,
        gallery_images=gallery_images,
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


def _write_gallery_image_and_thumb(
    raw_bytes: bytes,
    dest_path: Path,
    thumbs_dir: Path,
    sha256: str,
) -> Tuple[int, int, Optional[str], Optional[str]]:
    """Validate image bytes, write original to /media/<Performer>/Gallery/, and create WebP thumbnail."""
    import imagehash

    with Image.open(io.BytesIO(raw_bytes)) as img:
        img.load()
        normalized = ImageOps.exif_transpose(img)
        width, height = normalized.size
        phash_val = str(imagehash.phash(normalized))

        thumb_name = f"{sha256[:24]}.webp"
        thumb_dest = (thumbs_dir / thumb_name).resolve()
        if thumb_dest.is_relative_to(thumbs_dir.resolve()):
            thumb_dest.parent.mkdir(parents=True, exist_ok=True)
            thumb_copy = normalized.convert("RGB")
            thumb_copy.thumbnail((640, 960), Image.Resampling.LANCZOS)
            thumb_copy.save(thumb_dest, format="WEBP", quality=82, method=4)
        else:
            thumb_name = None

    dest_path.parent.mkdir(parents=True, exist_ok=True)
    dest_path.write_bytes(raw_bytes)
    return width, height, phash_val, thumb_name


async def import_babepedia_gallery_images(
    db,
    performer,
    image_urls: List[str],
    referer_url: Optional[str] = None,
) -> int:
    """Download Babepedia profile gallery images into /media/<Performer>/Gallery/ and index in SQLite."""
    import hashlib
    from sqlalchemy import select
    from sqlalchemy.orm import selectinload

    from app.models import MediaItem, MediaProvenance, MediaTypeEnum, PlatformEnum
    from app.services.ingest import choose_final_destination
    from app.services.scanner import _get_or_create_tag

    if not image_urls:
        return 0

    settings = get_settings()
    sem = asyncio.Semaphore(4)

    async def _download_one(url: str) -> Optional[Tuple[str, bytes, str]]:
        async with sem:
            try:
                raw_bytes, final_url = await _safe_fetch_bytes(
                    url,
                    max_bytes=MAX_GALLERY_IMAGE_BYTES,
                    allow_subdomains=True,
                    referer=referer_url,
                )
                return url, raw_bytes, final_url
            except BabepediaScraperError:
                return None
            except Exception:
                return None

    downloaded = await asyncio.gather(
        *(_download_one(u) for u in image_urls[:MAX_GALLERY_IMAGES_PER_IMPORT])
    )

    tag_platform = await _get_or_create_tag(db, "platform:other")
    tag_babepedia = await _get_or_create_tag(db, "source:babepedia")

    existing_hashes: set[str] = set(
        (
            await db.execute(
                select(MediaItem.sha256).where(
                    MediaItem.performer_id == performer.id,
                    MediaItem.is_trashed.is_(False),
                )
            )
        )
        .scalars()
        .all()
    )

    imported_count = 0
    for idx, entry in enumerate(downloaded, start=1):
        if entry is None:
            continue
        orig_url, raw_bytes, final_url = entry
        if len(raw_bytes) < 1024:
            continue

        sha256 = hashlib.sha256(raw_bytes).hexdigest()
        if sha256 in existing_hashes:
            existing_item = await db.scalar(
                select(MediaItem)
                .options(selectinload(MediaItem.provenance))
                .where(
                    MediaItem.performer_id == performer.id,
                    MediaItem.sha256 == sha256,
                )
            )
            if existing_item is not None and all(
                p.source_url.rstrip("/").lower() != final_url.rstrip("/").lower()
                for p in existing_item.provenance
            ):
                db.add(
                    MediaProvenance(
                        media_item_id=existing_item.id,
                        platform=PlatformEnum.OTHER.value,
                        source_url=final_url,
                        post_title="Babepedia Gallery",
                    )
                )
            continue

        parsed_path = urlparse(final_url).path
        raw_name = unquote(Path(parsed_path).name)
        if not raw_name or "." not in raw_name:
            raw_name = f"babepedia_{idx:02d}.jpg"

        dest_abs, rel_path = choose_final_destination(
            media_root=settings.media_dir,
            performer_name=performer.name,
            source_folder="Gallery",
            original_filename=raw_name,
            sha256=sha256,
        )

        try:
            width, height, phash_val, thumb_rel = await asyncio.to_thread(
                _write_gallery_image_and_thumb,
                raw_bytes,
                dest_abs,
                settings.thumbs_dir,
                sha256,
            )
        except Exception:
            if dest_abs.exists():
                try:
                    dest_abs.unlink()
                except OSError:
                    pass
            continue

        item = MediaItem(
            performer_id=performer.id,
            file_path=rel_path,
            thumb_path=thumb_rel,
            media_type=MediaTypeEnum.IMAGE.value,
            primary_platform=PlatformEnum.OTHER.value,
            width=width,
            height=height,
            file_size=len(raw_bytes),
            sha256=sha256,
            phash=phash_val,
        )
        item.tags.append(tag_platform)
        item.tags.append(tag_babepedia)
        db.add(item)
        await db.flush()

        db.add(
            MediaProvenance(
                media_item_id=item.id,
                platform=PlatformEnum.OTHER.value,
                source_url=final_url or orig_url,
                post_title="Babepedia Gallery",
            )
        )
        existing_hashes.add(sha256)
        imported_count += 1

    return imported_count
