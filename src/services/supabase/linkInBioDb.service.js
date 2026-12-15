import crypto from 'crypto';
import { config } from '../../config/env.js';
import { getSupabaseAdminClient as getSupabaseClient, isSupabaseConfigured } from '../../config/supabase.js';

const PAGES_TABLE = 'link_in_bio_pages';
const LINKS_TABLE = 'link_in_bio_links';
const EVENTS_TABLE = 'link_in_bio_events';
const AUTOMATIONS_TABLE = 'dm_automations';
const AUTOMATION_REDIRECT_EVENTS_TABLE = 'dm_automation_redirect_events';

const VISIT_DEDUPE_WINDOW_MS = 30 * 1000;
const CLICK_DEDUPE_WINDOW_MS = 15 * 1000;

const RESERVED_SLUGS = new Set([
  'api',
  'app',
  'auth',
  'bio',
  'contacts',
  'conversations',
  'create',
  'dashboard',
  'go',
  'link-in-bio',
  'login',
  'projects',
  'published',
  'r',
  'redirect',
  'schedule',
  'settings',
  'automations',
]);

const CLIPANDPOST_PROMO_HOSTS = new Set([
  'clipandpost.online',
  'www.clipandpost.online',
  'app.clipandpost.online',
]);

const isMissingTableError = (err) => {
  const msg = String(err?.message || '').toLowerCase();
  return err?.code === '42P01' || msg.includes('schema cache') || msg.includes('does not exist');
};

const formatDbError = (err, fallback) => {
  if (isMissingTableError(err)) {
    return 'Link in Bio tables are not initialized yet. Apply supabase/migrations/20261212000012_link_in_bio.sql and 20261215000013_link_in_bio_redirect_analytics.sql in Supabase.';
  }
  return err?.message || fallback;
};

export function generatePublicToken() {
  return crypto.randomBytes(16).toString('base64url');
}

export function isValidPublicToken(token) {
  return /^[A-Za-z0-9_-]{8,64}$/.test(String(token || '').trim());
}

export function isValidHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function getConfiguredFrontendHost() {
  try {
    return new URL(config.frontendUrl || 'http://localhost:3000').host.toLowerCase();
  } catch {
    return '';
  }
}

export function isRedirectLoopUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return false;
  if (/^\/go(\/|$|\?)/i.test(trimmed)) return true;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.host.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    const frontendHost = getConfiguredFrontendHost();
    const isOwnHost =
      CLIPANDPOST_PROMO_HOSTS.has(hostname) || (frontendHost && host === frontendHost);
    return isOwnHost && /^\/go(\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isInternalOrClipAndPostUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.host.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    if (CLIPANDPOST_PROMO_HOSTS.has(hostname)) return true;

    const frontendHost = getConfiguredFrontendHost();
    if (frontendHost && host === frontendHost) {
      return (
        parsed.pathname === '/' ||
        /^\/(bio|go|link-in-bio|login|dashboard|projects|schedule|published|automations|conversations|contacts|settings)(\/|$)/i.test(
          parsed.pathname
        )
      );
    }
    return false;
  } catch {
    return false;
  }
}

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

function ensureSocialLinksWithTokens(rawSocialLinks = []) {
  if (!Array.isArray(rawSocialLinks)) return { items: [], changed: false };
  let changed = false;
  const items = rawSocialLinks.map((item) => {
    if (!item || typeof item !== 'object') return item;
    if (item.platform === 'email' || String(item.url || '').trim().toLowerCase().startsWith('mailto:')) {
      return item;
    }
    if (isValidPublicToken(item.publicToken)) {
      return item;
    }
    changed = true;
    return { ...item, publicToken: generatePublicToken() };
  });
  return { items, changed };
}

async function attachAnalyticsToPages(client, pages) {
  if (!pages || pages.length === 0) return pages;
  const pageIds = pages.map((p) => p.id);

  const { data: events, error } = await client
    .from(EVENTS_TABLE)
    .select('page_id, link_id, public_token, link_kind, event_type')
    .in('page_id', pageIds);

  if (error) {
    if (isMissingTableError(error)) {
      return pages.map((page) => ({
        ...page,
        analytics: { promotionalVisits: 0, continueClicks: 0, hasEvents: false, socialCounts: {} },
        links: (page.links || []).map((link) => ({
          ...link,
          redirect_visits: 0,
          continue_clicks: 0,
        })),
      }));
    }
    throw new Error(formatDbError(error, 'Failed to load Link in Bio analytics events.'));
  }

  const pageMap = new Map();
  const linkMap = new Map();
  const socialMap = new Map();

  for (const ev of events || []) {
    const pStats = pageMap.get(ev.page_id) || { promotionalVisits: 0, continueClicks: 0 };
    if (ev.event_type === 'redirect_visit') pStats.promotionalVisits += 1;
    if (ev.event_type === 'destination_click') pStats.continueClicks += 1;
    pageMap.set(ev.page_id, pStats);

    if (ev.link_kind === 'link' && ev.link_id) {
      const lStats = linkMap.get(ev.link_id) || { redirectVisits: 0, continueClicks: 0 };
      if (ev.event_type === 'redirect_visit') lStats.redirectVisits += 1;
      if (ev.event_type === 'destination_click') lStats.continueClicks += 1;
      linkMap.set(ev.link_id, lStats);
    } else if (ev.link_kind === 'social' && ev.public_token) {
      const sStats = socialMap.get(ev.public_token) || { redirectVisits: 0, continueClicks: 0 };
      if (ev.event_type === 'redirect_visit') sStats.redirectVisits += 1;
      if (ev.event_type === 'destination_click') sStats.continueClicks += 1;
      socialMap.set(ev.public_token, sStats);
    }
  }

  return pages.map((page) => {
    const pStats = pageMap.get(page.id) || { promotionalVisits: 0, continueClicks: 0 };
    const socialCounts = {};
    for (const soc of Array.isArray(page.social_links) ? page.social_links : []) {
      if (soc?.publicToken && socialMap.has(soc.publicToken)) {
        socialCounts[soc.publicToken] = socialMap.get(soc.publicToken);
      }
    }

    return {
      ...page,
      analytics: {
        promotionalVisits: pStats.promotionalVisits,
        continueClicks: pStats.continueClicks,
        hasEvents: pStats.promotionalVisits > 0 || pStats.continueClicks > 0,
        socialCounts,
      },
      links: (page.links || []).map((link) => {
        const lStats = linkMap.get(link.id) || { redirectVisits: 0, continueClicks: 0 };
        return {
          ...link,
          redirect_visits: lStats.redirectVisits,
          continue_clicks: lStats.continueClicks,
        };
      }),
    };
  });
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

  const combined = pages.map((page) => ({
    ...page,
    links: linksByPage.get(page.id) || [],
  }));

  return attachAnalyticsToPages(client, combined);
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

  const [withAnalytics] = await attachAnalyticsToPages(client, [{ ...page, links: links || [] }]);
  return withAnalytics;
}

async function syncPageLinks(client, { pageId, userId, incomingLinks = [] }) {
  const { data: existingRows } = await client
    .from(LINKS_TABLE)
    .select('id, click_count, created_at, public_token')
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
    const existingToken = prev?.public_token || item.publicToken;
    const publicToken = isValidPublicToken(existingToken) ? existingToken : generatePublicToken();
    const cleanDescription = item.description ? String(item.description).trim().slice(0, 240) : null;

    return {
      id: cleanId,
      page_id: pageId,
      user_id: userId,
      title: String(item.title || '').trim(),
      description: cleanDescription || null,
      url: String(item.url || '').trim(),
      public_token: publicToken,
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

  const incomingIds = new Set(records.map((r) => r.id));
  const idsToDelete = (existingRows || []).map((r) => r.id).filter((id) => !incomingIds.has(id));

  if (idsToDelete.length > 0) {
    const { error: deleteErr } = await client
      .from(LINKS_TABLE)
      .delete()
      .eq('page_id', pageId)
      .eq('user_id', userId)
      .in('id', idsToDelete);

    if (deleteErr) throw new Error(formatDbError(deleteErr, 'Failed to remove deleted links.'));
  }

  if (records.length > 0) {
    const { data: upserted, error } = await client
      .from(LINKS_TABLE)
      .upsert(records, { onConflict: 'id' })
      .select()
      .order('sort_order', { ascending: true });

    if (error) throw new Error(formatDbError(error, 'Failed to save links.'));
    return upserted || [];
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

  const { items: socialLinksWithTokens } = ensureSocialLinksWithTokens(
    Array.isArray(payload.socialLinks) ? payload.socialLinks : []
  );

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
    social_links: socialLinksWithTokens,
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

  const [withAnalytics] = await attachAnalyticsToPages(client, [{ ...created, links }]);
  return withAnalytics;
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
    const prevSocialTokens = new Map(
      (Array.isArray(existing.social_links) ? existing.social_links : [])
        .filter((s) => s?.id && isValidPublicToken(s.publicToken))
        .map((s) => [s.id, s.publicToken])
    );
    const hydratedIncoming = (Array.isArray(payload.socialLinks) ? payload.socialLinks : []).map((s) => {
      if (s?.id && !isValidPublicToken(s.publicToken) && prevSocialTokens.has(s.id)) {
        return { ...s, publicToken: prevSocialTokens.get(s.id) };
      }
      return s;
    });
    updates.social_links = ensureSocialLinksWithTokens(hydratedIncoming).items;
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

  const [withAnalytics] = await attachAnalyticsToPages(client, [{ ...updated, links }]);
  return withAnalytics;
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

  const { items: socialWithTokens, changed: socialChanged } = ensureSocialLinksWithTokens(page.social_links);
  if (socialChanged) {
    await client
      .from(PAGES_TABLE)
      .update({ social_links: socialWithTokens })
      .eq('id', page.id);
    page.social_links = socialWithTokens;
  }

  const { data: links, error: linksErr } = await client
    .from(LINKS_TABLE)
    .select('*')
    .eq('page_id', page.id)
    .eq('enabled', true)
    .order('sort_order', { ascending: true });

  if (linksErr) throw new Error(formatDbError(linksErr, 'Failed to load page links.'));

  const hydratedLinks = await Promise.all(
    (links || []).map(async (link) => {
      if (isValidPublicToken(link.public_token)) return link;
      const nextToken = generatePublicToken();
      await client
        .from(LINKS_TABLE)
        .update({ public_token: nextToken })
        .eq('id', link.id);
      return { ...link, public_token: nextToken };
    })
  );

  return { found: true, reason: null, page: { ...page, links: hydratedLinks } };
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

export async function resolvePublicRedirectByToken(rawToken) {
  if (!isSupabaseConfigured()) throw new Error('Supabase credentials are not configured.');
  const token = String(rawToken || '').trim();
  if (!isValidPublicToken(token)) {
    return { found: false, reason: 'NOT_FOUND' };
  }

  const client = getSupabaseClient();

  const { data: link, error: linkErr } = await client
    .from(LINKS_TABLE)
    .select('*')
    .eq('public_token', token)
    .maybeSingle();

  if (linkErr) throw new Error(formatDbError(linkErr, 'Failed to resolve redirect link.'));

  if (link) {
    const { data: page, error: pageErr } = await client
      .from(PAGES_TABLE)
      .select('*')
      .eq('id', link.page_id)
      .maybeSingle();

    if (pageErr) throw new Error(formatDbError(pageErr, 'Failed to resolve creator page.'));
    if (!page) return { found: false, reason: 'NOT_FOUND' };
    if (page.status !== 'published') return { found: false, reason: 'UNPUBLISHED' };
    if (link.enabled === false) return { found: false, reason: 'DISABLED' };

    const destinationUrl = String(link.url || '').trim();
    if (!isValidHttpUrl(destinationUrl) || isRedirectLoopUrl(destinationUrl)) {
      return { found: false, reason: 'INVALID_URL' };
    }

    return {
      found: true,
      kind: 'link',
      publicToken: link.public_token,
      page,
      link,
      destinationUrl,
    };
  }

  const { data: socialPages, error: socialErr } = await client
    .from(PAGES_TABLE)
    .select('*')
    .eq('status', 'published')
    .contains('social_links', JSON.stringify([{ publicToken: token }]))
    .limit(1);

  if (socialErr) throw new Error(formatDbError(socialErr, 'Failed to resolve social redirect link.'));

  const socialPage = Array.isArray(socialPages) ? socialPages[0] : null;
  if (socialPage) {
    const socialItem = (Array.isArray(socialPage.social_links) ? socialPage.social_links : []).find(
      (s) => s?.publicToken === token
    );

    if (!socialItem || socialItem.platform === 'email') {
      return { found: false, reason: 'NOT_FOUND' };
    }

    const destinationUrl = String(socialItem.url || '').trim();
    if (!isValidHttpUrl(destinationUrl) || isRedirectLoopUrl(destinationUrl)) {
      return { found: false, reason: 'INVALID_URL' };
    }

    return {
      found: true,
      kind: 'social',
      publicToken: token,
      page: socialPage,
      socialItem,
      destinationUrl,
    };
  }

  const { data: automation, error: autoErr } = await client
    .from(AUTOMATIONS_TABLE)
    .select('*')
    .eq('public_token', token)
    .maybeSingle();

  if (autoErr) {
    const msg = String(autoErr.message || '').toLowerCase();
    if (autoErr.code === '42703' || isMissingTableError(autoErr) || msg.includes('public_token')) {
      return { found: false, reason: 'NOT_FOUND' };
    }
    throw new Error(formatDbError(autoErr, 'Failed to resolve automation redirect link.'));
  }

  if (!automation) return { found: false, reason: 'NOT_FOUND' };
  if (automation.status !== 'active') return { found: false, reason: 'DISABLED' };

  const destinationUrl =
    String(automation.button_url || '').trim() ||
    String(automation.trigger_config?.followGate?.gatedButtonUrl || '').trim();

  if (!isValidHttpUrl(destinationUrl) || isRedirectLoopUrl(destinationUrl)) {
    return { found: false, reason: 'INVALID_URL' };
  }

  return {
    found: true,
    kind: 'automation',
    publicToken: automation.public_token,
    automation,
    destinationUrl,
  };
}

export async function recordRedirectEvent({
  token,
  eventType,
  visitorHash,
  visitSessionId = null,
}) {
  if (eventType !== 'redirect_visit' && eventType !== 'destination_click') {
    throw new Error('Invalid redirect event type.');
  }

  const resolved = await resolvePublicRedirectByToken(token);
  if (!resolved.found) {
    return { ok: false, reason: resolved.reason || 'NOT_FOUND' };
  }

  const client = getSupabaseClient();
  const isAutomation = resolved.kind === 'automation';
  const targetEventsTable = isAutomation ? AUTOMATION_REDIRECT_EVENTS_TABLE : EVENTS_TABLE;
  const cleanSessionId =
    typeof visitSessionId === 'string' && visitSessionId.trim()
      ? visitSessionId.trim().slice(0, 100)
      : null;

  if (cleanSessionId) {
    const { data: existingBySession, error: sessionLookupErr } = await client
      .from(targetEventsTable)
      .select('id')
      .eq('public_token', resolved.publicToken)
      .eq('event_type', eventType)
      .eq('visit_session_id', cleanSessionId)
      .limit(1);

    if (sessionLookupErr) {
      if (isMissingTableError(sessionLookupErr)) {
        return {
          ok: true,
          recorded: false,
          duplicate: false,
          destinationUrl: resolved.destinationUrl,
        };
      }
      throw new Error(formatDbError(sessionLookupErr, 'Failed to verify redirect event deduplication.'));
    }

    if (existingBySession && existingBySession.length > 0) {
      return {
        ok: true,
        recorded: false,
        duplicate: true,
        destinationUrl: resolved.destinationUrl,
      };
    }
  }

  const dedupeMs = eventType === 'redirect_visit' ? VISIT_DEDUPE_WINDOW_MS : CLICK_DEDUPE_WINDOW_MS;
  const windowStartIso = new Date(Date.now() - dedupeMs).toISOString();

  const { data: recentByVisitor, error: visitorLookupErr } = await client
    .from(targetEventsTable)
    .select('id')
    .eq('public_token', resolved.publicToken)
    .eq('event_type', eventType)
    .eq('visitor_hash', visitorHash)
    .gte('created_at', windowStartIso)
    .limit(1);

  if (visitorLookupErr) {
    if (isMissingTableError(visitorLookupErr)) {
      return {
        ok: true,
        recorded: false,
        duplicate: false,
        destinationUrl: resolved.destinationUrl,
      };
    }
    throw new Error(formatDbError(visitorLookupErr, 'Failed to check recent redirect event.'));
  }

  if (recentByVisitor && recentByVisitor.length > 0) {
    return {
      ok: true,
      recorded: false,
      duplicate: true,
      destinationUrl: resolved.destinationUrl,
    };
  }

  const eventRow = isAutomation
    ? {
        id: `dme_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        automation_id: resolved.automation.id,
        user_id: resolved.automation.user_id,
        public_token: resolved.publicToken,
        event_type: eventType,
        visitor_hash: visitorHash,
        visit_session_id: cleanSessionId,
        created_at: new Date().toISOString(),
      }
    : {
        id: `lbe_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
        page_id: resolved.page.id,
        link_id: resolved.kind === 'link' ? resolved.link.id : null,
        user_id: resolved.page.user_id,
        public_token: resolved.publicToken,
        link_kind: resolved.kind,
        event_type: eventType,
        visitor_hash: visitorHash,
        visit_session_id: cleanSessionId,
        created_at: new Date().toISOString(),
      };

  const { error: insertErr } = await client.from(targetEventsTable).insert(eventRow);
  if (insertErr) {
    if (isMissingTableError(insertErr)) {
      return {
        ok: true,
        recorded: false,
        duplicate: false,
        destinationUrl: resolved.destinationUrl,
      };
    }
    throw new Error(formatDbError(insertErr, 'Failed to store redirect event.'));
  }

  if (!isAutomation && eventType === 'destination_click' && resolved.kind === 'link' && resolved.link?.id) {
    const { count, error: countErr } = await client
      .from(EVENTS_TABLE)
      .select('id', { count: 'exact', head: true })
      .eq('link_id', resolved.link.id)
      .eq('event_type', 'destination_click');

    const nextClickCount =
      !countErr && typeof count === 'number'
        ? count
        : Number(resolved.link.click_count || 0) + 1;

    await client
      .from(LINKS_TABLE)
      .update({ click_count: nextClickCount })
      .eq('id', resolved.link.id)
      .eq('page_id', resolved.page.id);
  }

  return {
    ok: true,
    recorded: true,
    duplicate: false,
    destinationUrl: resolved.destinationUrl,
  };
}
