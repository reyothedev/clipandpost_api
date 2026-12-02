import { config } from '../../config/env.js';

const getGraphBaseUrl = () => {
  const version = config.instagram.graphApiVersion || 'v21.0';
  return config.instagram.configId
    ? `https://graph.facebook.com/${version}`
    : `https://graph.instagram.com/${version}`;
};

export const SUPPORTED_VIDEO_MIME_TYPES = ['video/mp4', 'video/quicktime'];
export const SUPPORTED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
export const MIN_REEL_DURATION_SEC = 3;
export const MAX_REEL_DURATION_SEC = 900;
export const MAX_REEL_FILE_SIZE_BYTES = 1024 * 1024 * 1024;
export const MAX_THUMBNAIL_SIZE_BYTES = 8 * 1024 * 1024;

export class MetaPublishError extends Error {
  constructor(
    message,
    {
      code = 'META_ERROR',
      httpStatus = 500,
      retryable = false,
      tokenExpired = false,
      errorSubcode = null,
      errorType = null,
      fbtraceId = null,
      rawError = null
    } = {}
  ) {
    super(message);
    this.name = 'MetaPublishError';
    this.code = String(code);
    this.httpStatus = httpStatus;
    this.retryable = retryable;
    this.tokenExpired = tokenExpired;
    this.errorSubcode = errorSubcode;
    this.errorType = errorType;
    this.fbtraceId = fbtraceId;
    this.rawError = rawError;
  }
}

export const classifyMetaGraphError = (errorObj = {}, httpStatus = 500) => {
  const code = Number(errorObj.code || 0);
  const subcode = Number(errorObj.error_subcode || 0);
  const message = errorObj.error_user_msg || errorObj.message || 'Instagram API request failed.';
  const metaDetails = {
    errorSubcode: subcode || null,
    errorType: errorObj.type || null,
    fbtraceId: errorObj.fbtrace_id || null,
    rawError: errorObj && Object.keys(errorObj).length ? errorObj : null
  };

  if (code === 190 || code === 102 || subcode === 463 || subcode === 467) {
    return new MetaPublishError(message, {
      code: `META_${code}`,
      httpStatus,
      retryable: false,
      tokenExpired: true,
      ...metaDetails
    });
  }

  if ([1, 2, 4, 17, 32, 613].includes(code) || httpStatus >= 500 || httpStatus === 429) {
    return new MetaPublishError(message, {
      code: `META_${code || httpStatus}`,
      httpStatus,
      retryable: true,
      tokenExpired: false
    });
  }

  return new MetaPublishError(message, {
    code: code ? `META_${code}` : `HTTP_${httpStatus}`,
    httpStatus,
    retryable: false,
    tokenExpired: false
  });
};

export const validateReelMedia = (media = {}) => {
  const mimeType = String(media.mimeType || 'video/mp4').toLowerCase();
  if (!SUPPORTED_VIDEO_MIME_TYPES.includes(mimeType)) {
    return { valid: false, error: `Unsupported video MIME type "${mimeType}". Instagram Reels require MP4 or MOV.` };
  }

  const fileSize = Number(media.fileSize || 0);
  if (fileSize <= 0) return { valid: false, error: 'Clip file size is missing or zero.' };
  if (fileSize > MAX_REEL_FILE_SIZE_BYTES) {
    return { valid: false, error: "Clip exceeds Instagram's 1GB maximum file size limit." };
  }

  const duration = Number(media.duration || 0);
  if (duration > 0 && duration < MIN_REEL_DURATION_SEC) {
    return { valid: false, error: `Clip duration (${duration.toFixed(1)}s) is shorter than 3 seconds.` };
  }
  if (duration > MAX_REEL_DURATION_SEC) {
    return { valid: false, error: `Clip duration (${Math.round(duration)}s) exceeds 15 minutes.` };
  }

  if (media.thumbnailMetadata?.mimeType) {
    const thumbMime = String(media.thumbnailMetadata.mimeType).toLowerCase();
    if (!SUPPORTED_IMAGE_MIME_TYPES.includes(thumbMime)) {
      return { valid: false, error: `Unsupported cover image format "${thumbMime}". Use JPEG, PNG, or WebP.` };
    }
    if (Number(media.thumbnailMetadata.size || 0) > MAX_THUMBNAIL_SIZE_BYTES) {
      return { valid: false, error: 'Cover image exceeds 8MB maximum size for Instagram Reels.' };
    }
  }

  return { valid: true };
};

export const createReelsContainer = async ({ igUserId, accessToken, videoUrl, caption = '', coverUrl = null }) => {
  const baseUrl = getGraphBaseUrl();
  const params = new URLSearchParams({
    media_type: 'REELS',
    video_url: videoUrl,
    access_token: accessToken
  });
  if (caption) params.set('caption', caption);
  if (coverUrl) params.set('cover_url', coverUrl);

  let response;
  try {
    response = await fetch(`${baseUrl}/${encodeURIComponent(igUserId)}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString()
    });
  } catch (networkErr) {
    throw new MetaPublishError(`Network error creating Reels container: ${networkErr.message}`, {
      code: 'NETWORK_ERROR',
      httpStatus: 503,
      retryable: true
    });
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error || !data.id) {
    throw classifyMetaGraphError(data.error || {}, response.status);
  }
  return { containerId: String(data.id) };
};

export const getContainerStatus = async ({ containerId, accessToken }) => {
  const baseUrl = getGraphBaseUrl();
  const url = `${baseUrl}/${encodeURIComponent(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`;

  let response;
  try {
    response = await fetch(url, { method: 'GET' });
  } catch (networkErr) {
    throw new MetaPublishError(`Network error polling container status: ${networkErr.message}`, {
      code: 'NETWORK_ERROR',
      httpStatus: 503,
      retryable: true
    });
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    throw classifyMetaGraphError(data.error || {}, response.status);
  }
  return {
    statusCode: data.status_code || 'IN_PROGRESS',
    statusDetail: data.status || '',
    httpStatus: response.status,
    rawResponse: data
  };
};

export const waitForContainerReady = async ({ containerId, accessToken, maxWaitMs = 45000, pollIntervalMs = 3000 }) => {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const { statusCode, statusDetail } = await getContainerStatus({ containerId, accessToken });
    if (statusCode === 'FINISHED' || statusCode === 'PUBLISHED') return { ready: true, statusCode };
    if (statusCode === 'ERROR') {
      throw new MetaPublishError(`Instagram container processing failed${statusDetail ? `: ${statusDetail}` : '.'}`, {
        code: 'CONTAINER_ERROR',
        httpStatus: 422,
        retryable: false
      });
    }
    if (statusCode === 'EXPIRED') {
      throw new MetaPublishError('Instagram media container expired before publishing.', {
        code: 'CONTAINER_EXPIRED',
        httpStatus: 410,
        retryable: true
      });
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
  throw new MetaPublishError('Timed out waiting for Instagram to process the video container.', {
    code: 'CONTAINER_TIMEOUT',
    httpStatus: 504,
    retryable: true
  });
};

export const publishContainer = async ({ igUserId, containerId, accessToken }) => {
  const baseUrl = getGraphBaseUrl();
  const params = new URLSearchParams({ creation_id: containerId, access_token: accessToken });

  let response;
  try {
    response = await fetch(`${baseUrl}/${encodeURIComponent(igUserId)}/media_publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString()
    });
  } catch (networkErr) {
    throw new MetaPublishError(`Network error publishing Reels container: ${networkErr.message}`, {
      code: 'NETWORK_ERROR',
      httpStatus: 503,
      retryable: true
    });
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error || !data.id) {
    throw classifyMetaGraphError(data.error || {}, response.status);
  }
  return { mediaId: String(data.id) };
};

export const getMediaPermalink = async ({ mediaId, accessToken }) => {
  try {
    const baseUrl = getGraphBaseUrl();
    const url = `${baseUrl}/${encodeURIComponent(mediaId)}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`;
    const res = await fetch(url, { method: 'GET' });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.permalink ? String(data.permalink) : null;
  } catch {
    return null;
  }
};
