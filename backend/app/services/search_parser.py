"""Parameterized SQLAlchemy search parser for Trove power-user queries."""

from __future__ import annotations

import re
import shlex
from datetime import datetime, timezone
from typing import Dict, List, Optional, Tuple

from sqlalchemy import String, and_, cast, false, func, not_, or_, select

from app.models import MediaItem, MediaProvenance, Performer, Tag
from app.services.verified_dates import BirthdateParts, age_filter_date_window

_RATING_RE = re.compile(r"^rating:(>=|<=|>|<|=)?([0-5])$")
_MIN_DIM_RE = re.compile(r"^(width|height):(>=|<=|>|<|=)?(\d{1,5})$")
_YEAR_RANGE_RE = re.compile(r"^year:((?:19|20)\d{2})-((?:19|20)\d{2})$")
_YEAR_OP_RE = re.compile(r"^year:(>=|<=|>|<|=)?((?:19|20)\d{2})$")
_AGE_RANGE_RE = re.compile(r"^age:(\d{1,3})-(\d{1,3})$")
_AGE_OP_RE = re.compile(r"^age:(>=|<=|>|<|=)?(\d{1,3})$")


def _tokenize_query(raw_query: str) -> List[str]:
    """Split a search string preserving quoted values like performer:\"Clara Vance\"."""
    try:
        return shlex.split(raw_query)
    except ValueError:
        return raw_query.split()


def query_uses_age_filter(raw_query: Optional[str]) -> bool:
    """Quick check for whether a query includes any age: token."""
    if not raw_query:
        return False
    for token in _tokenize_query(raw_query):
        expr = token[1:] if token.startswith("-") and len(token) > 1 else token
        lower = expr.lower()
        if _AGE_RANGE_RE.fullmatch(lower) or _AGE_OP_RE.fullmatch(lower):
            return True
    return False


def _parse_numeric_op(op: Optional[str], column, value: int):
    operator = op or "="
    if operator == ">=":
        return column >= value
    if operator == "<=":
        return column <= value
    if operator == ">":
        return column > value
    if operator == "<":
        return column < value
    return column == value


def _split_namespace(expr: str) -> Tuple[Optional[str], str]:
    if ":" not in expr:
        return None, expr
    ns, val = expr.split(":", 1)
    return ns.strip().lower(), val.strip()


def _utc_year_start(year: int) -> datetime:
    return datetime(year, 1, 1, tzinfo=timezone.utc)


def _build_age_predicate(
    performer_birthdates: Optional[Dict[int, BirthdateParts]],
    *,
    min_age: Optional[int],
    max_age: Optional[int],
):
    if not performer_birthdates:
        return false()

    branches = []
    for performer_id, birth in performer_birthdates.items():
        start_dt, end_dt = age_filter_date_window(
            birth, min_age=min_age, max_age=max_age
        )
        checks = [
            MediaItem.performer_id == performer_id,
            MediaItem.original_posted_at.is_not(None),
        ]
        if start_dt is not None:
            checks.append(MediaItem.original_posted_at >= start_dt)
        if end_dt is not None:
            checks.append(MediaItem.original_posted_at < end_dt)
        branches.append(and_(*checks))

    return or_(*branches) if branches else false()


def apply_search_query(
    stmt,
    raw_query: str,
    *,
    performer_birthdates: Optional[Dict[int, BirthdateParts]] = None,
):
    """Apply namespaced search syntax and boolean exclusions safely via ORM predicates.

    Supported syntax:
      - performer:name / performer:"Clara Vance" / -performer:slug
      - platform:instagram / -platform:reddit (matches primary platform or merged provenance)
      - sub:subreddit / -sub:spam (matches sub:<name> tag OR MediaProvenance.subreddit)
      - tag:editorial / -tag:selfie (matches tag:<val> or exact <val> tag)
      - rating:>=4 / rating:<=2 / rating:>3 / rating:5 / -rating:0
      - year:2022 / year:>=2021 / year:2020-2023 / -year:2020
      - age:23 / age:>=21 / age:20-23 / -age:19 (verified posting date + performer birthdate)
      - has:date / is:dated / -has:date
      - is:favorite / -is:favorite
      - type:video / type:image / -type:video
      - merged:true / has:provenance / has:tags
      - width:>=1080 / height:>=1920
      - arbitrary namespace:value tags (e.g. outfit:bikini, -hair:blonde)
      - free text matching tags, performer name/aliases, file path, provenance title/caption/subreddit
    """
    tokens = _tokenize_query(raw_query)

    for token in tokens:
        if not token:
            continue

        negated = token.startswith("-") and len(token) > 1
        expr = token[1:] if negated else token
        lower_expr = expr.lower()

        if not lower_expr:
            continue

        # Rating comparator: rating:>=4, rating:5, -rating:0
        rating_match = _RATING_RE.fullmatch(lower_expr)
        if rating_match:
            cond = _parse_numeric_op(
                rating_match.group(1), MediaItem.rating, int(rating_match.group(2))
            )
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        # Dimension comparator: width:>=1080, height:>=1920
        dim_match = _MIN_DIM_RE.fullmatch(lower_expr)
        if dim_match:
            col = MediaItem.width if dim_match.group(1) == "width" else MediaItem.height
            inner = _parse_numeric_op(
                dim_match.group(2), col, int(dim_match.group(3))
            )
            if negated:
                stmt = stmt.where(col.is_(None) | not_(inner))
            else:
                stmt = stmt.where(col.is_not(None) & inner)
            continue

        # Verified posting year range: year:2020-2023
        year_range_match = _YEAR_RANGE_RE.fullmatch(lower_expr)
        if year_range_match:
            y1 = int(year_range_match.group(1))
            y2 = int(year_range_match.group(2))
            lo_yr, hi_yr = (y1, y2) if y1 <= y2 else (y2, y1)
            inner = (MediaItem.original_posted_at >= _utc_year_start(lo_yr)) & (
                MediaItem.original_posted_at < _utc_year_start(hi_yr + 1)
            )
            if negated:
                stmt = stmt.where(MediaItem.original_posted_at.is_(None) | not_(inner))
            else:
                stmt = stmt.where(MediaItem.original_posted_at.is_not(None) & inner)
            continue

        # Verified posting year comparator: year:2022, year:>=2021, -year:2020
        year_op_match = _YEAR_OP_RE.fullmatch(lower_expr)
        if year_op_match:
            op = year_op_match.group(1) or "="
            yr = int(year_op_match.group(2))
            if op == ">=":
                inner = MediaItem.original_posted_at >= _utc_year_start(yr)
            elif op == ">":
                inner = MediaItem.original_posted_at >= _utc_year_start(yr + 1)
            elif op == "<=":
                inner = MediaItem.original_posted_at < _utc_year_start(yr + 1)
            elif op == "<":
                inner = MediaItem.original_posted_at < _utc_year_start(yr)
            else:
                inner = (MediaItem.original_posted_at >= _utc_year_start(yr)) & (
                    MediaItem.original_posted_at < _utc_year_start(yr + 1)
                )
            if negated:
                stmt = stmt.where(MediaItem.original_posted_at.is_(None) | not_(inner))
            else:
                stmt = stmt.where(MediaItem.original_posted_at.is_not(None) & inner)
            continue

        # Performer age-at-posting range: age:20-23
        age_range_match = _AGE_RANGE_RE.fullmatch(lower_expr)
        if age_range_match:
            a1 = int(age_range_match.group(1))
            a2 = int(age_range_match.group(2))
            lo_age, hi_age = (a1, a2) if a1 <= a2 else (a2, a1)
            cond = _build_age_predicate(
                performer_birthdates, min_age=lo_age, max_age=hi_age
            )
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        # Performer age-at-posting comparator: age:23, age:>=21, age:<=25
        age_op_match = _AGE_OP_RE.fullmatch(lower_expr)
        if age_op_match:
            op = age_op_match.group(1) or "="
            val_age = int(age_op_match.group(2))
            min_age: Optional[int] = None
            max_age: Optional[int] = None
            if op == ">=":
                min_age = val_age
            elif op == ">":
                min_age = val_age + 1
            elif op == "<=":
                max_age = val_age
            elif op == "<":
                max_age = val_age - 1
            else:
                min_age = val_age
                max_age = val_age
            cond = _build_age_predicate(
                performer_birthdates, min_age=min_age, max_age=max_age
            )
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        ns, val = _split_namespace(lower_expr)

        if ns == "performer" and val:
            normalized = val.replace("_", " ").strip()
            slug_like = normalized.replace(" ", "-")
            name_pat = f"%{normalized}%"
            slug_pat = f"%{slug_like}%"
            cond = MediaItem.performer.has(
                func.lower(Performer.name).like(name_pat)
                | func.lower(Performer.slug).like(slug_pat)
                | func.lower(cast(Performer.aliases, String)).like(name_pat)
            )
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if ns == "platform" and val:
            cond = (
                (func.lower(MediaItem.primary_platform) == val)
                | MediaItem.provenance.any(func.lower(MediaProvenance.platform) == val)
                | MediaItem.tags.any(func.lower(Tag.name) == f"platform:{val}")
            )
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if ns == "sub" and val:
            clean_sub = val.removeprefix("r/").removeprefix("/r/").strip()
            if clean_sub:
                cond = (
                    MediaItem.tags.any(func.lower(Tag.name) == f"sub:{clean_sub}")
                    | MediaItem.provenance.any(
                        func.lower(func.coalesce(MediaProvenance.subreddit, ""))
                        == clean_sub
                    )
                )
                stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if ns == "tag" and val:
            cond = MediaItem.tags.any(
                (func.lower(Tag.name) == f"tag:{val}")
                | (func.lower(Tag.name) == val)
            )
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if ns == "type" and val in ("image", "video"):
            cond = MediaItem.media_type == val
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if lower_expr in ("has:date", "is:dated", "has:posted"):
            cond = MediaItem.original_posted_at.is_not(None)
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if lower_expr in ("is:favorite", "is:fav"):
            cond = MediaItem.is_favorite.is_(True)
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if lower_expr in ("is:rated", "has:rating"):
            cond = MediaItem.rating > 0
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if lower_expr in ("merged:true", "is:merged", "has:merged"):
            merged_subq = (
                select(func.count(MediaProvenance.id))
                .where(MediaProvenance.media_item_id == MediaItem.id)
                .correlate(MediaItem)
                .scalar_subquery()
            )
            cond = merged_subq > 1
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if lower_expr == "has:provenance":
            cond = MediaItem.provenance.any()
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        if lower_expr == "has:tags":
            cond = MediaItem.tags.any()
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        # Any other namespaced tag like outfit:bikini, mood:studio
        if ns is not None and val:
            full_tag = f"{ns}:{val}"
            cond = MediaItem.tags.any(func.lower(Tag.name) == full_tag)
            stmt = stmt.where(not_(cond) if negated else cond)
            continue

        # Free-text search fallback across tags, performer, path, and provenance metadata
        pattern = f"%{lower_expr}%"
        cond = (
            MediaItem.tags.any(func.lower(Tag.name).like(pattern))
            | MediaItem.performer.has(
                func.lower(Performer.name).like(pattern)
                | func.lower(Performer.slug).like(pattern)
            )
            | func.lower(MediaItem.file_path).like(pattern)
            | MediaItem.provenance.any(
                func.lower(func.coalesce(MediaProvenance.post_title, "")).like(pattern)
                | func.lower(func.coalesce(MediaProvenance.post_caption, "")).like(
                    pattern
                )
                | func.lower(func.coalesce(MediaProvenance.subreddit, "")).like(pattern)
            )
        )
        stmt = stmt.where(not_(cond) if negated else cond)

    return stmt
