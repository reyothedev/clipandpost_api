import crypto from 'crypto';
import { config } from '../config/env.js';
import {
  listUserPages,
  getOwnedPageById,
  isSlugAvailable,
  createPageRecord,
  updatePageRecord,
  deletePageRecord,
  getPublicPageBySlug,
  recordPublicPageView,
  recordPublicLinkClick,
  resolvePublicRedirectByToken,
  recordRedirectEvent,
  generatePublicToken,
  isValidPublicToken,
  isValidHttpUrl,
  isInternalOrClipAndPostUrl,
} from '../services/supabase/linkInBioDb.service.js';
import {
  buildLinkBioAssetKey,
  generatePresignedPutUrl,
  generatePresignedGetUrl,
} from '../services/storage/r2.service.js';
import { getOwnedInstagramAccountRecord } from '../services/supabase/db.service.js';

const VALID_ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const VALID_BUTTON_STYLES = new Set(['filled', 'outline', 'soft']);
const VALID_BUTTON_SHAPES = new Set(['square', 'rounded', 'pill']);
const VALID_PROFILE_PRESENTATIONS = new Set(['circle', 'rounded', 'square']);
const VALID_FONT_FAMILIES = new Set(['inter', 'poppins', 'serif', 'mono']);
const VALID_SOCIAL_PLATFORMS = new Set([
  'instagram',
  'youtube',
  'tiktok',
  'x',
  'linkedin',
  'website',
  'email',
]);

const SOCIAL_META_MAP = {
  instagram: { label: 'Instagram', iconName: 'instagram' },
  youtube: { label: 'YouTube', iconName: 'video' },
  tiktok: { label: 'TikTok', iconName: 'film' },
  x: { label: 'X / Twitter', iconName: 'atSign' },
  linkedin: { label: 'LinkedIn', iconName: 'users' },
  website: { label: 'Website', iconName: 'globe' },
  email: { label: 'Email', iconName: 'mail' },
};

function buildVisitorHash(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  const ip = forwarded || req.ip || 'unknown';
  const ua = String(req.headers['user-agent'] || '');
  const dayKey = new Date().toISOString().slice(0, 10);
  const secret =
    config.tokenEncryptionKey || config.supabase.serviceRoleKey || 'clipandpost_visitor_salt';

  return crypto
    .createHmac('sha256', String(secret))
    .update(`${dayKey}|${ip}|${ua}`)
    .digest('hex')
    .slice(0, 32);
}

function isPrefetchRequest(req) {
  const secPurpose = String(req.headers['sec-purpose'] || '').toLowerCase();
  const purpose = String(req.headers.purpose || '').toLowerCase();
  return (
    secPurpose.includes('prefetch') ||
    purpose.includes('prefetch') ||
    Boolean(req.headers['x-middleware-prefetch']) ||
    Boolean(req.headers['next-router-prefetch'])
  );
}

function normalizeTheme(raw) {
  const t = raw && typeof raw === 'object' ? raw : {};
  return {
    presetId: String(t.presetId || 'clean-white').trim(),
    backgroundColor: String(t.backgroundColor || 'slate').trim(),
    buttonStyle: VALID_BUTTON_STYLES.has(t.buttonStyle) ? t.buttonStyle : 'filled',
    buttonColor: String(t.buttonColor || 'blue').trim(),
    textColor: String(t.textColor || 'navy').trim(),
    fontFamily: VALID_FONT_FAMILIES.has(t.fontFamily) ? t.fontFamily : 'inter',
    buttonShape: VALID_BUTTON_SHAPES.has(t.buttonShape) ? t.buttonShape : 'rounded',
    profilePresentation: VALID_PROFILE_PRESENTATIONS.has(t.profilePresentation)
      ? t.profilePresentation
      : 'circle',
  };
}

function normalizeAndValidateSocialLinks(rawList) {
  if (!Array.isArray(rawList)) return { valid: true, items: [] };
  const items = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const platform = VALID_SOCIAL_PLATFORMS.has(item.platform) ? item.platform : 'website';
    const url = String(item.url || '').trim();
    if (!url) continue;

    if (platform === 'email') {
      const cleanEmail = url.replace(/^mailto:/i, '');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return { valid: false, error: 'Enter a valid email address for the email social link.' };
      }
      items.push({
        id: String(item.id || `soc_${platform}_${items.length}`),
        platform,
        url: `mailto:${cleanEmail}`,
      });
      continue;
    }

    const withProto = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    if (!isValidHttpUrl(withProto)) {
      return { valid: false, error: `Invalid URL for ${platform} social link.` };
    }
    items.push({
      id: String(item.id || `soc_${platform}_${items.length}`),
      platform,
      url: withProto,
      publicToken: isValidPublicToken(item.publicToken) ? item.publicToken : generatePublicToken(),
    });
  }
  return { valid: true, items };
}

function normalizeAndValidateLinks(rawLinks, { requireComplete = false } = {}) {
  if (!Array.isArray(rawLinks)) return { valid: true, items: [] };
  const items = [];
  for (let i = 0; i < rawLinks.length; i += 1) {
    const item = rawLinks[i];
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title || '').trim();
    const description = String(item.description || '').trim().slice(0, 240);
    const rawUrl = String(item.url || '').trim();
    const enabled = item.enabled !== false;

    if (!title && !rawUrl && !requireComplete) continue;

    if (!title) {
      return { valid: false, error: `Link #${i + 1} needs a title.` };
    }
    const normalizedUrl = rawUrl && /^https?:\/\//i.test(rawUrl) ? rawUrl : rawUrl ? `https://${rawUrl}` : '';
    if (!normalizedUrl || !isValidHttpUrl(normalizedUrl)) {
      return { valid: false, error: `Link "${title}" needs a valid http:// or https:// URL.` };
    }

    items.push({
      id: item.id,
      title,
      description: description || null,
      url: normalizedUrl,
      publicToken: isValidPublicToken(item.publicToken) ? item.publicToken : undefined,
      iconName: item.iconName ? String(item.iconName).trim() : null,
      thumbnailKey: item.thumbnailKey ? String(item.thumbnailKey).trim() : null,
      thumbnailUrl: item.thumbnailUrl ? String(item.thumbnailUrl).trim() : null,
      enabled,
    });
  }
  return { valid: true, items };
}

async function resolveSignedAssetUrl(key, fallbackUrl = null) {
  if (!key) return fallbackUrl || null;
  const signed = await generatePresignedGetUrl(key, 3600).catch(() => null);
  return signed?.success && signed.url ? signed.url : fallbackUrl || null;
}

function mapPublicSocialLinks(rawSocialLinks) {
  const list = Array.isArray(rawSocialLinks) ? rawSocialLinks : [];
  return list
    .filter((item) => item && typeof item === 'object' && String(item.url || '').trim())
    .map((item) => {
      const platform = VALID_SOCIAL_PLATFORMS.has(item.platform) ? item.platform : 'website';
      const url = String(item.url || '').trim();
      const isDirect =
        platform === 'email' ||
        /^mailto:/i.test(url) ||
        !isValidHttpUrl(url) ||
        isInternalOrClipAndPostUrl(url) ||
        !isValidPublicToken(item.publicToken);

      return {
        publicToken: item.publicToken || null,
        platform,
        useInterstitial: !isDirect,
        redirectPath: !isDirect ? `/go/${encodeURIComponent(item.publicToken)}` : null,
        url: isDirect ? url : null,
      };
    });
}

async function mapPageResponse(row, { isPublic = false } = {}) {
  const profileImageUrl = await resolveSignedAssetUrl(
    row.profile_image_key,
    row.profile_image_url
  );
  const links = await Promise.all(
    (row.links || []).map(async (link) => {
      const thumbUrl = await resolveSignedAssetUrl(link.thumbnail_key, link.thumbnail_url);

      if (isPublic) {
        const useInterstitial =
          isValidHttpUrl(link.url) &&
          !isInternalOrClipAndPostUrl(link.url) &&
          isValidPublicToken(link.public_token);

        return {
          publicToken: link.public_token || null,
          title: link.title,
          description: link.description || '',
          iconName: link.icon_name || null,
          thumbnailUrl: thumbUrl,
          enabled: link.enabled !== false,
          sortOrder: Number(link.sort_order || 0),
          useInterstitial,
          redirectPath: useInterstitial ? `/go/${encodeURIComponent(link.public_token)}` : null,
          url: useInterstitial ? null : link.url,
        };
      }

      const redirectVisits = Number(link.redirect_visits || 0);
      const continueClicks = Number(link.continue_clicks || 0);

      return {
        id: link.id,
        publicToken: link.public_token || null,
        title: link.title,
        description: link.description || '',
        url: link.url,
        iconName: link.icon_name || null,
        thumbnailUrl: thumbUrl,
        thumbnailKey: link.thumbnail_key || null,
        enabled: link.enabled !== false,
        sortOrder: Number(link.sort_order || 0),
        redirectVisits,
        continueClicks,
        clickCount: continueClicks,
      };
    })
  );

  if (isPublic) {
    return {
      slug: row.slug,
      displayName: row.display_name || '',
      username: row.username || '',
      bio: row.bio || '',
      verifiedBadge: Boolean(row.verified_badge),
      profileImageUrl,
      theme: normalizeTheme(row.theme),
      socialLinks: mapPublicSocialLinks(row.social_links),
      status: row.status || 'draft',
      links,
    };
  }

  const promotionalVisits = Number(row.analytics?.promotionalVisits || 0);
  const continueClicks = Number(row.analytics?.continueClicks || 0);
  const socialLinks = Array.isArray(row.social_links) ? row.social_links : [];
  const socialAnalytics = socialLinks
    .filter((s) => s?.publicToken && row.analytics?.socialCounts?.[s.publicToken])
    .map((s) => ({
      publicToken: s.publicToken,
      platform: s.platform,
      label: SOCIAL_META_MAP[s.platform]?.label || s.platform,
      redirectVisits: Number(row.analytics.socialCounts[s.publicToken]?.redirectVisits || 0),
      continueClicks: Number(row.analytics.socialCounts[s.publicToken]?.continueClicks || 0),
    }));

  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name || '',
    username: row.username || '',
    bio: row.bio || '',
    verifiedBadge: Boolean(row.verified_badge),
    profileImageUrl,
    profileImageKey: row.profile_image_key || null,
    theme: normalizeTheme(row.theme),
    socialLinks,
    status: row.status || 'draft',
    links,
    instagramAccountId: row.instagram_account_id || '',
    viewCount: Number(row.view_count || 0),
    totalClicks: continueClicks,
    analytics: {
      promotionalVisits,
      continueClicks,
      hasEvents: Boolean(row.analytics?.hasEvents),
      socialLinks: socialAnalytics,
    },
    publishedAt: row.published_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const listPages = async (req, res, next) => {
  try {
    const rows = await listUserPages(req.userId);
    const pages = await Promise.all(rows.map((r) => mapPageResponse(r)));
    return res.json({ success: true, pages });
  } catch (err) {
    return next(err);
  }
};

export const checkSlug = async (req, res, next) => {
  try {
    const slug = String(req.query.slug || '').trim();
    const excludeId = req.query.excludeId ? String(req.query.excludeId).trim() : null;
    const result = await isSlugAvailable(slug, excludeId);
    return res.json({ success: true, ...result });
  } catch (err) {
    return next(err);
  }
};

export const createPage = async (req, res, next) => {
  try {
    const body = req.body || {};
    if (body.instagramAccountId) {
      const owned = await getOwnedInstagramAccountRecord(req.userId, body.instagramAccountId);
      if (!owned) {
        return res.status(400).json({ success: false, error: 'Selected Instagram account was not found.' });
      }
    }

    const linksCheck = normalizeAndValidateLinks(body.links || []);
    if (!linksCheck.valid) {
      return res.status(400).json({ success: false, error: linksCheck.error });
    }
    const socialCheck = normalizeAndValidateSocialLinks(body.socialLinks || []);
    if (!socialCheck.valid) {
      return res.status(400).json({ success: false, error: socialCheck.error });
    }

    const created = await createPageRecord(req.userId, {
      instagramAccountId: body.instagramAccountId || '',
      slug: body.slug || '',
      displayName: body.displayName || '',
      username: body.username || '',
      bio: body.bio || '',
      verifiedBadge: Boolean(body.verifiedBadge),
      profileImageKey: body.profileImageKey || null,
      profileImageUrl: body.profileImageUrl || null,
      theme: normalizeTheme(body.theme),
      socialLinks: socialCheck.items,
      links: linksCheck.items,
      status: body.status === 'published' ? 'published' : 'draft',
    });

    const page = await mapPageResponse(created);
    return res.status(201).json({ success: true, page });
  } catch (err) {
    if (err.message?.includes('slug') || err.message?.includes('taken') || err.message?.includes('reserved')) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return next(err);
  }
};

export const updatePage = async (req, res, next) => {
  try {
    const existing = await getOwnedPageById(req.params.id, req.userId);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Link in Bio page not found.' });
    }

    const body = req.body || {};
    const updates = {};

    if (body.slug !== undefined) updates.slug = body.slug;
    if (body.displayName !== undefined) updates.displayName = body.displayName;
    if (body.username !== undefined) updates.username = body.username;
    if (body.bio !== undefined) updates.bio = body.bio;
    if (body.verifiedBadge !== undefined) updates.verifiedBadge = body.verifiedBadge;
    if (body.profileImageKey !== undefined) updates.profileImageKey = body.profileImageKey;
    if (body.profileImageUrl !== undefined) updates.profileImageUrl = body.profileImageUrl;
    if (body.theme !== undefined) updates.theme = normalizeTheme(body.theme);

    if (body.links !== undefined) {
      const linksCheck = normalizeAndValidateLinks(body.links);
      if (!linksCheck.valid) {
        return res.status(400).json({ success: false, error: linksCheck.error });
      }
      updates.links = linksCheck.items;
    }

    if (body.socialLinks !== undefined) {
      const socialCheck = normalizeAndValidateSocialLinks(body.socialLinks);
      if (!socialCheck.valid) {
        return res.status(400).json({ success: false, error: socialCheck.error });
      }
      updates.socialLinks = socialCheck.items;
    }

    const updated = await updatePageRecord(req.params.id, req.userId, updates);
    const page = await mapPageResponse(updated);
    return res.json({ success: true, page });
  } catch (err) {
    if (err.message?.includes('slug') || err.message?.includes('taken') || err.message?.includes('reserved')) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return next(err);
  }
};

export const publishPage = async (req, res, next) => {
  try {
    const existing = await getOwnedPageById(req.params.id, req.userId);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Link in Bio page not found.' });
    }

    const body = req.body || {};
    const displayName = String(body.displayName ?? existing.display_name ?? '').trim();
    const rawLinks = body.links !== undefined ? body.links : existing.links;
    const linksCheck = normalizeAndValidateLinks(rawLinks, { requireComplete: true });
    if (!linksCheck.valid) {
      return res.status(400).json({ success: false, error: linksCheck.error });
    }
    if (!displayName) {
      return res.status(400).json({ success: false, error: 'Display name is required before publishing.' });
    }

    const enabledCount = linksCheck.items.filter((l) => l.enabled !== false).length;
    if (enabledCount === 0) {
      return res.status(400).json({
        success: false,
        error: 'Add and enable at least one link before publishing your page.',
      });
    }

    const socialCheck = normalizeAndValidateSocialLinks(
      body.socialLinks !== undefined ? body.socialLinks : existing.social_links
    );
    if (!socialCheck.valid) {
      return res.status(400).json({ success: false, error: socialCheck.error });
    }

    const updated = await updatePageRecord(req.params.id, req.userId, {
      slug: body.slug !== undefined ? body.slug : undefined,
      displayName,
      username: body.username !== undefined ? body.username : existing.username,
      bio: body.bio !== undefined ? body.bio : existing.bio,
      verifiedBadge: body.verifiedBadge !== undefined ? body.verifiedBadge : existing.verified_badge,
      profileImageKey: body.profileImageKey !== undefined ? body.profileImageKey : existing.profile_image_key,
      profileImageUrl: body.profileImageUrl !== undefined ? body.profileImageUrl : existing.profile_image_url,
      theme: body.theme !== undefined ? normalizeTheme(body.theme) : normalizeTheme(existing.theme),
      socialLinks: socialCheck.items,
      links: linksCheck.items,
      status: 'published',
    });

    const page = await mapPageResponse(updated);
    return res.json({ success: true, page });
  } catch (err) {
    if (err.message?.includes('slug') || err.message?.includes('taken') || err.message?.includes('reserved')) {
      return res.status(400).json({ success: false, error: err.message });
    }
    return next(err);
  }
};

export const unpublishPage = async (req, res, next) => {
  try {
    const updated = await updatePageRecord(req.params.id, req.userId, { status: 'unpublished' });
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Link in Bio page not found.' });
    }
    const page = await mapPageResponse(updated);
    return res.json({ success: true, page });
  } catch (err) {
    return next(err);
  }
};

export const removePage = async (req, res, next) => {
  try {
    const existing = await getOwnedPageById(req.params.id, req.userId);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Link in Bio page not found.' });
    }
    await deletePageRecord(req.params.id, req.userId);
    return res.json({ success: true, deletedId: req.params.id });
  } catch (err) {
    return next(err);
  }
};

export const presignImageUpload = async (req, res, next) => {
  try {
    const { pageId = 'draft', assetType = 'avatar', mimeType = 'image/jpeg' } = req.body || {};
    if (!VALID_ALLOWED_IMAGE_TYPES.has(mimeType)) {
      return res.status(400).json({
        success: false,
        error: 'Unsupported image format. Upload JPEG, PNG, or WebP.',
      });
    }

    const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
    const storageKey = buildLinkBioAssetKey(req.userId, pageId, assetType, ext);
    const putRes = await generatePresignedPutUrl({
      userId: req.userId,
      storageKey,
      mimeType,
    });

    if (!putRes.isConfigured || !putRes.uploadUrl) {
      return res.status(500).json({
        success: false,
        error: putRes.error || 'Image upload storage is unavailable.',
      });
    }

    const previewUrl = await resolveSignedAssetUrl(putRes.storageKey, null);
    return res.json({
      success: true,
      storageKey: putRes.storageKey,
      uploadUrl: putRes.uploadUrl,
      previewUrl,
    });
  } catch (err) {
    return next(err);
  }
};

export const getPublicPage = async (req, res, next) => {
  try {
    const result = await getPublicPageBySlug(req.params.slug);
    if (!result.found || !result.page) {
      return res.status(404).json({
        success: false,
        reason: result.reason || 'NOT_FOUND',
        error:
          result.reason === 'UNPUBLISHED'
            ? 'This Link in Bio page is not published.'
            : 'Link in Bio page not found.',
      });
    }

    const page = await mapPageResponse(result.page, { isPublic: true });
    return res.json({ success: true, page });
  } catch (err) {
    return next(err);
  }
};

export const trackPublicView = async (req, res, next) => {
  try {
    if (isPrefetchRequest(req)) {
      return res.json({ success: true, recorded: false });
    }
    await recordPublicPageView(req.params.slug);
    return res.json({ success: true });
  } catch (err) {
    return next(err);
  }
};

export const trackPublicClick = async (req, res, next) => {
  try {
    const tracked = await recordPublicLinkClick(req.params.slug, req.params.linkId);
    if (!tracked) {
      return res.status(404).json({ success: false, error: 'Link not found.' });
    }
    return res.json({ success: true, ...tracked });
  } catch (err) {
    return next(err);
  }
};

export const getPublicRedirectMeta = async (req, res, next) => {
  try {
    const resolved = await resolvePublicRedirectByToken(req.params.token);
    if (!resolved.found) {
      const reason = resolved.reason || 'NOT_FOUND';
      const errorMap = {
        UNPUBLISHED: 'This creator page is currently unpublished.',
        DISABLED: 'This link is currently disabled by the creator.',
        INVALID_URL: 'This link destination is unavailable or invalid.',
        NOT_FOUND: 'This link could not be found or may have been removed.',
      };
      return res.status(404).json({
        success: false,
        reason,
        error: errorMap[reason] || errorMap.NOT_FOUND,
      });
    }

    if (resolved.kind === 'automation') {
      const auto = resolved.automation;
      const cleanHandle = String(auto.instagram_username || '').replace(/^@+/, '').trim();
      const labelTitle =
        String(auto.button_label || '').trim() ||
        String(auto.trigger_config?.followGate?.gatedButtonLabel || '').trim() ||
        'Requested Resource';

      return res.json({
        success: true,
        link: {
          publicToken: resolved.publicToken,
          kind: 'automation',
          platform: 'instagram',
          title: labelTitle,
          description: '',
          iconName: 'externalLink',
          thumbnailUrl: null,
          creator: cleanHandle
            ? {
                slug: null,
                displayName: `@${cleanHandle}`,
                username: cleanHandle,
                profileImageUrl: null,
                verifiedBadge: false,
              }
            : null,
        },
      });
    }

    const profileImageUrl = await resolveSignedAssetUrl(
      resolved.page.profile_image_key,
      resolved.page.profile_image_url
    );

    let thumbnailUrl = null;
    let title = '';
    let description = '';
    let iconName = null;
    let platform = null;

    if (resolved.kind === 'link') {
      thumbnailUrl = await resolveSignedAssetUrl(
        resolved.link.thumbnail_key,
        resolved.link.thumbnail_url
      );
      title = resolved.link.title;
      description = resolved.link.description || '';
      iconName = resolved.link.icon_name || 'externalLink';
    } else {
      platform = resolved.socialItem.platform;
      const meta = SOCIAL_META_MAP[platform] || SOCIAL_META_MAP.website;
      title = `${meta.label} Profile`;
      description = '';
      iconName = meta.iconName;
    }

    return res.json({
      success: true,
      link: {
        publicToken: resolved.publicToken,
        kind: resolved.kind,
        platform,
        title,
        description,
        iconName,
        thumbnailUrl,
        creator: {
          slug: resolved.page.slug,
          displayName: resolved.page.display_name || '',
          username: resolved.page.username || '',
          profileImageUrl,
          verifiedBadge: Boolean(resolved.page.verified_badge),
        },
      },
    });
  } catch (err) {
    return next(err);
  }
};

export const trackPublicRedirectVisit = async (req, res, next) => {
  try {
    if (isPrefetchRequest(req)) {
      return res.json({ success: true, recorded: false, duplicate: false });
    }

    const result = await recordRedirectEvent({
      token: req.params.token,
      eventType: 'redirect_visit',
      visitorHash: buildVisitorHash(req),
      visitSessionId: req.body?.visitSessionId,
    });

    if (!result.ok) {
      return res.status(404).json({
        success: false,
        reason: result.reason || 'NOT_FOUND',
        error: 'This link is no longer available.',
      });
    }

    return res.json({
      success: true,
      recorded: Boolean(result.recorded),
      duplicate: Boolean(result.duplicate),
    });
  } catch (err) {
    return next(err);
  }
};

export const continuePublicRedirect = async (req, res, next) => {
  try {
    const result = await recordRedirectEvent({
      token: req.params.token,
      eventType: 'destination_click',
      visitorHash: buildVisitorHash(req),
      visitSessionId: req.body?.visitSessionId,
    });

    if (!result.ok || !result.destinationUrl) {
      return res.status(404).json({
        success: false,
        reason: result.reason || 'NOT_FOUND',
        error: 'This link is no longer available.',
      });
    }

    return res.json({
      success: true,
      destinationUrl: result.destinationUrl,
      recorded: Boolean(result.recorded),
      duplicate: Boolean(result.duplicate),
    });
  } catch (err) {
    return next(err);
  }
};
