import crypto from 'crypto';
import { getSupabaseAdminClient as getSupabaseClient, isSupabaseConfigured } from '../../config/supabase.js';

const PAGES_TABLE = 'link_in_bio_pages';
const LINKS_TABLE = 'link_in_bio_links';

const RESERVED_SLUGS = new Set([
  'api',
  'app',
  'auth',
  'bio',
  'contacts',
  'conversations',
  'create',
  'dashboard',
  'link-in-bio',
  'login',
  'projects',
  'published',
  'schedule',
  'settings',
  'automations',
]);

const isMissingTableError = (err) => {
  const msg = String(err?.message || '').toLowerCase();
  return err?.code === '42P01' || msg.includes('schema cache') || msg.includes('does not exist');
};

const formatDbError = (err, fallback) => {
  if (isMissingTableError(err)) {
    return "Link in Bio tables are not initialized yet. Apply supabase/migrations/20261212000012_link_in_bio.sql in Supabase.";
  }
  return err?.message || fallback;
};

export function normalizeSlug(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function validateSlug(raw) {
  const slug = normalizeSlug(raw);
  if (!slug || slug.length < 2) {
    return { valid: false, slug, error: 'Page URL slug must be at least 2 characters.' };
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,38}[a-z0-9]$/.test(slug)) {
    return { valid: false, slug, error: 'Slug may only contain letters, numbers, hyphens, and underscores.' };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { valid: false, slug, error: `"${slug}" is a reserved word. Choose another slug.` };
  }
  return { valid: true, slug };
}

export async function isSlugAvailable(rawSlug, excludePageId = null) {
  if (!isSupabaseConfigured()) throw new Error('Supabase credentials are not configured.');
  const check = validateSlug(rawSlug);
  if (!check.valid) return { available: false, slug: check.slug, reason: check.error };

  let query = getSupabaseClient()
    .from(PAGES_TABLE)
    .select('id')
    .eq('slug', check.slug)
    .limit(1);

  if (excludePageId) {
    query = query.neq('id', excludePageId);
  }

  const { data, error } = await query;
  if (error) throw new Error(formatDbError(error, 'Failed to check slug availability.'));

  const available = !data || data.length === 0;
  return {
    available,
    slug: check.slug,
    reason: available ? null : 'This page URL is already taken.',
  };
}

export async function generateUniqueSlug(seed, excludePageId = null) {
  const base = normalizeSlug(seed) || `creator-${crypto.randomBytes(2).toString('hex')}`;
  const validBase = RESERVED_SLUGS.has(base) || base.length < 2 ? `${base}-bio` : base;

  const first = await isSlugAvailable(validBase, excludePageId);
  if (first.available) return first.slug;

  for (let i = 1; i <= 15; i += 1) {
    const candidate = `${validBase.slice(0, 34)}-${i}`;
    const check = await isSlugAvailable(candidate, excludePageId);
    if (check.available) return check.slug;
  }

  return `${validBase.slice(0, 30)}-${crypto.randomBytes(3).toString('hex')}`;
}

export async function listUserPages(userId) {
  if (!isSupabaseConfigured()) throw new Error('Supabase credentials are not configured.');
  const client = getSupabaseClient();

  const { data: pages, error } = await client
    .from(PAGES_TABLE)
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });

  if (error) throw new Error(formatDbError(error, 'Failed to load Link in Bio pages.'));
  if (!pages || pages.length === 0) return [];

  const pageIds = pages.map((p) => p.id);
  const { data: links, error: linksErr } = await client
    .from(LINKS_TABLE)
    .select('*')
    .in('page_id', pageIds)
    .eq('user_id', userId)
    .order('sort_order', { ascending: true });

  if (linksErr) throw new Error(formatDbError(linksErr, 'Failed to load Link in Bio links.'));

  const linksByPage = new Map();
  for (const row of links || []) {
    if (!linksByPage.has(row.page_id)) linksByPage.set(row.page_id, []);
    linksByPage.get(row.page_id).push(row);
  }

  return pages.map((page) => ({
    ...page,
    links: linksByPage.get(page.id) || [],
  }));
}

export async function getOwnedPageById(pageId, userId) {
  if (!isSupabaseConfigured() || !pageId) return null;
  const client = getSupabaseClient();

  const { data: page, error } = await client
    .from(PAGES_TABLE)
    .select('*')
    .eq('id', pageId)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) throw new Error(formatDbError(error, 'Failed to fetch Link in Bio page.'));
  if (!page) return null;

  const { data: links, error: linksErr } = await client
    .from(LINKS_TABLE)
    .select('*')
    .eq('page_id', page.id)
    .eq('user_id', userId)
    .order('sort_order', { ascending: true });

  if (linksErr) throw new Error(formatDbError(linksErr, 'Failed to fetch Link in Bio links.'));

  return { ...page, links: links || [] };
}

async function syncPageLinks(client, { pageId, userId, incomingLinks = [] }) {
  const { data: existingRows } = await client
    .from(LINKS_TABLE)
    .select('id, click_count, created_at')
    .eq('page_id', pageId)
    .eq('user_id', userId);

  const existingMap = new Map((existingRows || []).map((r) => [r.id, r]));
  const now = new Date().toISOString();

  const records = incomingLinks.map((item, index) => {
    const cleanId =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim()
        : `lbl_${Date.now()}_${index}_${crypto.randomBytes(3).toString('hex')}`;
    const prev = existingMap.get(cleanId);
    return {
      id: cleanId,
      page_id: pageId,
      user_id: userId,
      title: String(item.title || '').trim(),
      url: String(item.url || '').trim(),
      icon_name: item.iconName ? String(item.iconName).trim() : null,
      thumbnail_key: item.thumbnailKey ? String(item.thumbnailKey).trim() : null,
      thumbnail_url: item.thumbnailUrl ? String(item.thumbnailUrl).trim() : null,
      enabled: item.enabled !== false,
      sort_order: index,
      click_count: prev ? Number(prev.click_count || 0) : 0,
      created_at: prev?.created_at || now,
      updated_at: now,
    };
  });

  await client.from(LINKS_TABLE).delete().eq('page_id', pageId).eq('user_id', userId);

  if (records.length > 0) {
    const { data: inserted, error } = await client
      .from(LINKS_TABLE)
      .insert(records)
      .select()
      .order('sort_order', { ascending: true });

    if (error) throw new Error(formatDbError(error, 'Failed to save links.'));
    return inserted || [];
  }

  return [];
}

export async function createPageRecord(userId, payload) {
  if (!isSupabaseConfigured()) throw new Error('Supabase credentials are not configured.');
  const client = getSupabaseClient();
  const now = new Date().toISOString();
  const id = `lib_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;

  const slugResult = payload.slug
    ? await isSlugAvailable(payload.slug)
    : { available: true, slug: await generateUniqueSlug(payload.username || payload.displayName || 'creator') };

  if (!slugResult.available) {
    throw new Error(slugResult.reason || 'That page URL slug is unavailable.');
  }

  const pageInsert = {
    id,
    user_id: userId,
    instagram_account_id: String(payload.instagramAccountId || '').trim(),
    slug: slugResult.slug,
    display_name: String(payload.displayName || '').trim(),
    username: String(payload.username || '').trim(),
    bio: String(payload.bio || '').trim(),
    verified_badge: Boolean(payload.verifiedBadge),
    profile_image_key: payload.profileImageKey || null,
    profile_image_url: payload.profileImageUrl || null,
    theme: payload.theme || {},
    social_links: Array.isArray(payload.socialLinks) ? payload.socialLinks : [],
    status: payload.status === 'published' ? 'published' : 'draft',
    view_count: 0,
    published_at: payload.status === 'published' ? now : null,
    created_at: now,
    updated_at: now,
  };

  const { data: created, error } = await client
    .from(PAGES_TABLE)
    .insert(pageInsert)
    .select()
    .single();

  if (error) throw new Error(formatDbError(error, 'Failed to create Link in Bio page.'));

  const links = await syncPageLinks(client, {
    pageId: created.id,
    userId,
    incomingLinks: payload.links || [],
  });

  return { ...created, links };
}

export async function updatePageRecord(pageId, userId, payload) {
  if (!isSupabaseConfigured()) throw new Error('Supabase credentials are not configured.');
  const client = getSupabaseClient();
  const existing = await getOwnedPageById(pageId, userId);
  if (!existing) return null;

  const updates = {
    updated_at: new Date().toISOString(),
  };

  if (payload.slug !== undefined) {
    const check = await isSlugAvailable(payload.slug, pageId);
    if (!check.available) {
      throw new Error(check.reason || 'That page URL slug is unavailable.');
    }
    updates.slug = check.slug;
  }

  if (payload.instagramAccountId !== undefined) {
    updates.instagram_account_id = String(payload.instagramAccountId || '').trim();
  }
  if (payload.displayName !== undefined) updates.display_name = String(payload.displayName || '').trim();
  if (payload.username !== undefined) updates.username = String(payload.username || '').trim();
  if (payload.bio !== undefined) updates.bio = String(payload.bio || '').trim();
  if (payload.verifiedBadge !== undefined) updates.verified_badge = Boolean(payload.verifiedBadge);
  if (payload.profileImageKey !== undefined) updates.profile_image_key = payload.profileImageKey || null;
  if (payload.profileImageUrl !== undefined) updates.profile_image_url = payload.profileImageUrl || null;
  if (payload.theme !== undefined) updates.theme = payload.theme || {};
  if (payload.socialLinks !== undefined) {
    updates.social_links = Array.isArray(payload.socialLinks) ? payload.socialLinks : [];
  }
  if (payload.status !== undefined) {
    updates.status = payload.status;
    if (payload.status === 'published' && !existing.published_at) {
      updates.published_at = updates.updated_at;
    }
  }

  const { data: updated, error } = await client
    .from(PAGES_TABLE)
    .update(updates)
    .eq('id', pageId)
    .eq('user_id', userId)
    .select()
    .single();

  if (error) throw new Error(formatDbError(error, 'Failed to update Link in Bio page.'));

  const links =
    payload.links !== undefined
      ? await syncPageLinks(client, { pageId, userId, incomingLinks: payload.links })
      : existing.links;

  return { ...updated, links };
}

export async function deletePageRecord(pageId, userId) {
  if (!isSupabaseConfigured()) throw new Error('Supabase credentials are not configured.');
  const { error } = await getSupabaseClient()
    .from(PAGES_TABLE)
    .delete()
    .eq('id', pageId)
    .eq('user_id', userId);

  if (error) throw new Error(formatDbError(error, 'Failed to delete Link in Bio page.'));
  return true;
}

export async function getPublicPageBySlug(rawSlug) {
  if (!isSupabaseConfigured()) throw new Error('Supabase credentials are not configured.');
  const slug = normalizeSlug(rawSlug);
  if (!slug) return { found: false, reason: 'NOT_FOUND', page: null };

  const client = getSupabaseClient();
  const { data: page, error } = await client
    .from(PAGES_TABLE)
    .select('*')
    .eq('slug', slug)
    .maybeSingle();

  if (error) throw new Error(formatDbError(error, 'Failed to load public Link in Bio page.'));
  if (!page) return { found: false, reason: 'NOT_FOUND', page: null };
  if (page.status !== 'published') return { found: false, reason: 'UNPUBLISHED', page: null };

  const { data: links, error: linksErr } = await client
    .from(LINKS_TABLE)
    .select('*')
    .eq('page_id', page.id)
    .eq('enabled', true)
    .order('sort_order', { ascending: true });

  if (linksErr) throw new Error(formatDbError(linksErr, 'Failed to load page links.'));

  return { found: true, reason: null, page: { ...page, links: links || [] } };
}

export async function recordPublicPageView(rawSlug) {
  const res = await getPublicPageBySlug(rawSlug);
  if (!res.found || !res.page) return false;

  const client = getSupabaseClient();
  const nextViews = Number(res.page.view_count || 0) + 1;
  await client
    .from(PAGES_TABLE)
    .update({ view_count: nextViews })
    .eq('id', res.page.id)
    .eq('status', 'published');
  return true;
}

export async function recordPublicLinkClick(rawSlug, linkId) {
  const res = await getPublicPageBySlug(rawSlug);
  if (!res.found || !res.page || !linkId) return null;

  const target = (res.page.links || []).find((l) => l.id === linkId);
  if (!target) return null;

  const nextClicks = Number(target.click_count || 0) + 1;
  await getSupabaseClient()
    .from(LINKS_TABLE)
    .update({ click_count: nextClicks })
    .eq('id', target.id)
    .eq('page_id', res.page.id);

  return { linkId: target.id, url: target.url, clickCount: nextClicks };
}
