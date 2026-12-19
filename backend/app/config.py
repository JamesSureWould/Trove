"""Configuration loader for Trove using Pydantic Settings."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import List

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables or defaults."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "Trove"
    app_version: str = "0.1.0"
    port: int = 8080

    # Unraid volume directories
    config_dir: Path = Field(default=Path("/config"), alias="CONFIG_DIR")
    media_dir: Path = Field(default=Path("/media"), alias="MEDIA_DIR")
    downloads_dir: Path = Field(default=Path("/downloads"), alias="DOWNLOADS_DIR")
    frontend_dist_dir: Path = Field(
        default=Path("/app/frontend/dist"),
        alias="FRONTEND_DIST_DIR",
    )

    # Deduplication & scraper controls
    global_phash_dedup: bool = Field(default=False, alias="GLOBAL_PHASH_DEDUP")
    phash_threshold: int = Field(default=6, ge=0, le=32, alias="PHASH_THRESHOLD")
    default_rate_limit_seconds: float = Field(
        default=2.0, ge=0.0, le=60.0, alias="DEFAULT_RATE_LIMIT_SECONDS"
    )

    # Explicit CORS origins (comma-separated string)
    cors_origins_raw: str = Field(
        default="http://localhost:3000,http://127.0.0.1:3000,http://localhost:8080",
        alias="CORS_ORIGINS",
    )

    @property
    def db_path(self) -> Path:
        return self.config_dir / "trove.db"

    @property
    def database_url(self) -> str:
        return f"sqlite+aiosqlite:///{self.db_path.as_posix()}"

    @property
    def thumbs_dir(self) -> Path:
        return self.config_dir / "thumbs"

    @property
    def staging_dir(self) -> Path:
        return self.downloads_dir

    @property
    def cookies_dir(self) -> Path:
        return self.config_dir / "cookies"

    @property
    def archives_dir(self) -> Path:
        return self.config_dir / "archives"

    @property
    def tmp_dir(self) -> Path:
        return self.downloads_dir / "tmp"

    @property
    def gallery_dl_conf_path(self) -> Path:
        return self.config_dir / "gallery-dl.conf"

    @property
    def cors_origins(self) -> List[str]:
        return [
            origin.strip()
            for origin in self.cors_origins_raw.split(",")
            if origin.strip()
        ]

    def ensure_directories(self) -> None:
        """Create required /config, /downloads, and /media directories plus starter gallery-dl.conf."""
        for directory in (
            self.config_dir,
            self.thumbs_dir,
            self.cookies_dir,
            self.archives_dir,
            self.downloads_dir,
            self.tmp_dir,
            self.media_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)

        default_conf = Path(__file__).resolve().parent / "defaults" / "gallery-dl.conf"
        if default_conf.is_file() and not self.gallery_dl_conf_path.exists():
            try:
                self.gallery_dl_conf_path.write_bytes(default_conf.read_bytes())
            except OSError:
                pass


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()
