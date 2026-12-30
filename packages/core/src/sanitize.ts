import type { EmbedKind } from './types.js';

const SAFE_HREF_RE = /^(https?:|mailto:)/i;
const SAFE_HTTP_URL_RE = /^https?:\/\/[^\s<>'"]+$/i;
const SAFE_RELATIVE_PATH_RE = /^(\/(?!\/)|\.\/|\.\.\/)[^\s<>'"]*$/;
const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i;

const YOUTUBE_WATCH_RE =
  /^https?:\/\/(?:www\.|m\.)?youtube\.com\/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]{6,20})(?:[&#]|$)/i;
const YOUTUBE_SHORT_RE = /^https?:\/\/youtu\.be\/([A-Za-z0-9_-]{6,20})(?:[?#]|$)/i;
const YOUTUBE_EMBED_RE =
  /^https?:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{6,20})(?:[?#]|$)/i;
const VIMEO_RE = /^https?:\/\/(?:www\.)?vimeo\.com\/(\d{4,15})(?:[?#]|$)/i;
const VIMEO_PLAYER_RE = /^https?:\/\/player\.vimeo\.com\/video\/(\d{4,15})(?:[?#]|$)/i;

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC_COLOR_RE = /^(?:rgb|rgba|hsl|hsla|oklch)\(\s*[0-9.%,/\sdeg+-]+\s*\)$/i;
const NAMED_COLOR_RE = /^[a-z]{3,20}$/i;

export function sanitizeHref(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_HREF_RE.test(trimmed)) return null;
  return trimmed;
}

export function sanitizeMediaUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (
    SAFE_HTTP_URL_RE.test(trimmed) ||
    SAFE_RELATIVE_PATH_RE.test(trimmed) ||
    SAFE_RASTER_DATA_URI_RE.test(trimmed)
  ) {
    return trimmed;
  }
  return null;
}

export function sanitizeEmbedUrl(
  raw: string | undefined,
  kind: EmbedKind,
): { url: string; resolvedKind: EmbedKind } | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (kind === 'video' || kind === 'audio') {
    if (SAFE_HTTP_URL_RE.test(trimmed) || SAFE_RELATIVE_PATH_RE.test(trimmed)) {
      return { url: trimmed, resolvedKind: kind };
    }
    return null;
  }

  if (kind === 'embed') {
    const ytMatch =
      YOUTUBE_WATCH_RE.exec(trimmed) ??
      YOUTUBE_SHORT_RE.exec(trimmed) ??
      YOUTUBE_EMBED_RE.exec(trimmed);
    if (ytMatch?.[1]) {
      return {
        url: `https://www.youtube-nocookie.com/embed/${ytMatch[1]}`,
        resolvedKind: 'embed',
      };
    }

    const vimeoMatch = VIMEO_RE.exec(trimmed) ?? VIMEO_PLAYER_RE.exec(trimmed);
    if (vimeoMatch?.[1]) {
      return {
        url: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
        resolvedKind: 'embed',
      };
    }

    if (SAFE_HTTP_URL_RE.test(trimmed)) {
      return { url: trimmed, resolvedKind: 'bookmark' };
    }
    return null;
  }

  if (SAFE_HTTP_URL_RE.test(trimmed)) {
    return { url: trimmed, resolvedKind: 'bookmark' };
  }
  return null;
}

export function sanitizeCssColor(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (HEX_COLOR_RE.test(trimmed) || FUNC_COLOR_RE.test(trimmed) || NAMED_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  return null;
}
