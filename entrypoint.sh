#!/usr/bin/env bash
set -euo pipefail

PUID="${PUID:-99}"
PGID="${PGID:-100}"
TZ="${TZ:-UTC}"
PORT="${PORT:-8080}"
CONFIG_DIR="${CONFIG_DIR:-/config}"
MEDIA_DIR="${MEDIA_DIR:-/media}"
DOWNLOADS_DIR="${DOWNLOADS_DIR:-/downloads}"

# Configure container timezone when zoneinfo exists
if [ -f "/usr/share/zoneinfo/${TZ}" ]; then
    ln -snf "/usr/share/zoneinfo/${TZ}" /etc/localtime
    echo "${TZ}" > /etc/timezone
fi

# Ensure a group exists for PGID (handles existing PGID=100 'users' on Debian)
if ! getent group "${PGID}" >/dev/null 2>&1; then
    groupadd -o -g "${PGID}" trove
fi
GROUP_NAME="$(getent group "${PGID}" | cut -d: -f1)"

# Ensure a user exists for PUID (handles existing PUID=99 or creates 'trove')
if ! getent passwd "${PUID}" >/dev/null 2>&1; then
    useradd -o -u "${PUID}" -g "${PGID}" -d /config -s /usr/sbin/nologin trove
fi
USER_NAME="$(getent passwd "${PUID}" | cut -d: -f1)"

# Prepare persistent Unraid /config, /downloads (temp/staging), and /media directories
mkdir -p \
    "${CONFIG_DIR}" \
    "${CONFIG_DIR}/thumbs" \
    "${CONFIG_DIR}/cookies" \
    "${CONFIG_DIR}/archives" \
    "${DOWNLOADS_DIR}" \
    "${DOWNLOADS_DIR}/tmp" \
    "${MEDIA_DIR}"

# Seed starter gallery-dl.conf on first run without overwriting user customizations
if [ ! -f "${CONFIG_DIR}/gallery-dl.conf" ] && [ -f "/app/backend/app/defaults/gallery-dl.conf" ]; then
    cp /app/backend/app/defaults/gallery-dl.conf "${CONFIG_DIR}/gallery-dl.conf"
fi

# Ensure the runtime user owns /config, /downloads, and /app; avoid recursive chown on /media
# so large multi-terabyte Unraid shares boot instantaneously.
chown -R "${PUID}:${PGID}" "${CONFIG_DIR}" /app/backend
chown -R "${PUID}:${PGID}" "${DOWNLOADS_DIR}" 2>/dev/null || true
if [ "$(stat -c '%u:%g' "${MEDIA_DIR}" 2>/dev/null || echo '')" != "${PUID}:${PGID}" ]; then
    chown "${PUID}:${PGID}" "${MEDIA_DIR}" 2>/dev/null || true
fi

echo "[trove] Starting Uvicorn as ${USER_NAME} (${PUID}:${PGID}) on port ${PORT} (TZ=${TZ})"
cd /app/backend

exec gosu "${PUID}:${PGID}" uvicorn app.main:app \
    --host 0.0.0.0 \
    --port "${PORT}" \
    --proxy-headers \
    --forwarded-allow-ips="*"
