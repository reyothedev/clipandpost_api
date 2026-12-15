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

function isValidHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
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
      url: normalizedUrl,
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

async function mapPageResponse(row, { isPublic = false } = {}) {
  const profileImageUrl = await resolveSignedAssetUrl(
    row.profile_image_key,
    row.profile_image_url
  );
  const links = await Promise.all(
    (row.links || []).map(async (link) => {
      const thumbUrl = await resolveSignedAssetUrl(link.thumbnail_key, link.thumbnail_url);
      const base = {
        id: link.id,
        title: link.title,
        url: link.url,
        iconName: link.icon_name || null,
        thumbnailUrl: thumbUrl,
        enabled: link.enabled !== false,
        sortOrder: Number(link.sort_order || 0),
      };
      if (!isPublic) {
        base.thumbnailKey = link.thumbnail_key || null;
        base.clickCount = Number(link.click_count || 0);
      }
      return base;
    })
  );

  const basePage = {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name || '',
    username: row.username || '',
    bio: row.bio || '',
    verifiedBadge: Boolean(row.verified_badge),
    profileImageUrl,
    theme: normalizeTheme(row.theme),
    socialLinks: Array.isArray(row.social_links) ? row.social_links : [],
    status: row.status || 'draft',
    links,
  };

  if (!isPublic) {
    const totalClicks = links.reduce((sum, l) => sum + Number(l.clickCount || 0), 0);
    basePage.instagramAccountId = row.instagram_account_id || '';
    basePage.profileImageKey = row.profile_image_key || null;
    basePage.viewCount = Number(row.view_count || 0);
    basePage.totalClicks = totalClicks;
    basePage.publishedAt = row.published_at || null;
    basePage.createdAt = row.created_at;
    basePage.updatedAt = row.updated_at;
  }

  return basePage;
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
