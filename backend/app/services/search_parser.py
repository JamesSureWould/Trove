"""Parameterized SQLAlchemy search parser for Trove power-user queries."""

from __future__ import annotations

import re
import shlex
from typing import List, Optional, Tuple

from sqlalchemy import String, cast, func, not_, select

from app.models import MediaItem, MediaProvenance, Performer, Tag

_RATING_RE = re.compile(r"^rating:(>=|<=|>|<|=)?([0-5])$")
_MIN_DIM_RE = re.compile(r"^(width|height):(>=|<=|>|<|=)?(\d{1,5})$")


def _tokenize_query(raw_query: str) -> List[str]:
    """Split a search string preserving quoted values like performer:\"Clara Vance\"."""
    try:
        return shlex.split(raw_query)
    except ValueError:
        return raw_query.split()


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


def apply_search_query(stmt, raw_query: str):
    """Apply namespaced search syntax and boolean exclusions safely via ORM predicates.

    Supported syntax:
      - performer:name / performer:"Clara Vance" / -performer:slug
      - platform:instagram / -platform:reddit (matches primary platform or merged provenance)
      - sub:subreddit / -sub:spam (matches sub:<name> tag OR MediaProvenance.subreddit)
      - tag:editorial / -tag:selfie (matches tag:<val> or exact <val> tag)
      - rating:>=4 / rating:<=2 / rating:>3 / rating:5 / -rating:0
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
            cond = col.is_not(None) & _parse_numeric_op(
                dim_match.group(2), col, int(dim_match.group(3))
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
