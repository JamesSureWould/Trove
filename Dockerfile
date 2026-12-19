# ==============================================================================
# Stage 1: Build React + Vite + TypeScript SPA
# ==============================================================================
FROM node:22-slim AS frontend-builder

WORKDIR /build

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then \
      npm ci --no-audit --no-fund; \
    else \
      npm install --no-audit --no-fund; \
    fi

COPY index.html tsconfig.json vite.config.ts ./
COPY src/ ./src/

RUN npm run build

# ==============================================================================
# Stage 2: Python 3.12 FastAPI + FFmpeg + gallery-dl Single Container
# ==============================================================================
FROM python:3.12-slim AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PUID=99 \
    PGID=100 \
    TZ=UTC \
    PORT=8080 \
    CONFIG_DIR=/config \
    MEDIA_DIR=/media \
    DOWNLOADS_DIR=/downloads \
    FRONTEND_DIST_DIR=/app/frontend/dist

# Install FFmpeg, gosu (for safe PUID/PGID privilege drop), tzdata, and curl
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    gosu \
    tzdata \
    curl \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install Python backend dependencies (includes gallery-dl and yt-dlp)
COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --upgrade pip \
    && pip install -r /app/backend/requirements.txt \
    && ffmpeg -version >/dev/null \
    && gallery-dl --version >/dev/null \
    && yt-dlp --version >/dev/null

# Copy backend source & compiled React SPA
COPY backend/ /app/backend/
COPY --from=frontend-builder /build/dist /app/frontend/dist

# Copy container entrypoint
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# Create default mount points
RUN mkdir -p /config /media /downloads

VOLUME ["/config", "/media", "/downloads"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS http://127.0.0.1:${PORT}/api/health || exit 1

ENTRYPOINT ["/entrypoint.sh"]
