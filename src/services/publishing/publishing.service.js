import { getSupabaseAdminClient as getSupabaseClient } from "../../config/supabase.js";
import {
  getConnectedInstagramAccountWithToken,
  getOwnedInstagramAccountRecord,
  markInstagramAccountStatus,
  pauseUserSchedules,
  updateScheduleEntry,
  syncScheduleCompletion,
  recalculateSubsequentScheduleEntries,
  markSubsequentEntriesBlocked,
} from "../supabase/db.service.js";
import {
  checkR2ObjectExists,
  generatePresignedGetUrl,
} from "../storage/r2.service.js";
import {
  MetaPublishError,
  validateReelMedia,
  createReelsContainer,
  getContainerStatus,
  waitForContainerReady,
  publishContainer,
  getMediaPermalink,
} from "../instagram/instagramPublisher.service.js";

const MAX_DEFAULT_ATTEMPTS = 3;
const PRESIGNED_GET_TTL_SECONDS = 3600;

export const resolveCaptionTemplate = (
  template,
  { clipNo, projectName } = {},
) => {
  if (!template) return "";
  let result = String(template);
  if (clipNo !== undefined && clipNo !== null) {
    result = result.replace(/\{\{\s*clip_no\s*\}\}/gi, String(clipNo));
  }
  if (projectName !== undefined && projectName !== null) {
    result = result.replace(
      /\{\{\s*project[\s_]+name\s*\}\}/gi,
      String(projectName),
    );
  }
  return result;
};

const logPublishEvent = (level, event, meta = {}) => {
  const payload = {
    ts: new Date().toISOString(),
    scope: "instagram_publisher",
    event,
    ...meta,
  };
  if (level === "error") console.error(JSON.stringify(payload));
  else console.log(JSON.stringify(payload));
};

const computeNextRetryAt = (attemptCount) => {
  const delaySeconds = Math.pow(2, Math.max(0, attemptCount - 1)) * 60;
  return new Date(Date.now() + delaySeconds * 1000).toISOString();
};

const resolvePublishingAccount = async (client, { userId, projectId, entry, activeSchedule }) => {
  let targetAccountId = entry?.instagram_account_id || activeSchedule?.instagram_account_id || null;
  if (!targetAccountId && projectId) {
    const { data: proj } = await client
      .from("projects")
      .select("instagram_account_id")
      .eq("id", projectId)
      .eq("user_id", userId)
      .maybeSingle();
    targetAccountId = proj?.instagram_account_id || null;
  }

  const igAccount = await getConnectedInstagramAccountWithToken(userId, targetAccountId);
  if (!igAccount) {
    const record = targetAccountId
      ? await getOwnedInstagramAccountRecord(userId, targetAccountId)
      : null;
    await pauseUserSchedules(userId, targetAccountId || null);
    const label = record?.username ? ` (@${record.username})` : "";
    throw new MetaPublishError(
      `Instagram account${label} is disconnected. Pending schedules for this account have been paused.`,
      {
        code: "ACCOUNT_DISCONNECTED",
        retryable: false,
      },
    );
  }

  if (igAccount.token_expires_at && new Date(igAccount.token_expires_at) <= new Date()) {
    await markInstagramAccountStatus(igAccount.id, "expired");
    await pauseUserSchedules(userId, igAccount.id);
    throw new MetaPublishError(
      `Instagram connection expired for @${igAccount.username}. Please reconnect that account.`,
      {
        code: "TOKEN_EXPIRED",
        retryable: false,
        tokenExpired: true,
      },
    );
  }

  return igAccount;
};

export const publishClaimedEntry = async (entry, schedule = null) => {
  const client = getSupabaseClient();
  const attemptCount = (entry.attempt_count || 0) + 1;
  const maxAttempts = entry.max_attempts || MAX_DEFAULT_ATTEMPTS;

  try {
    let activeSchedule = schedule;
    if (!activeSchedule) {
      const { data: schedRow, error: schedErr } = await client
        .from("schedules")
        .select("*")
        .eq("id", entry.schedule_id)
        .single();
      if (schedErr || !schedRow) {
        throw new MetaPublishError("Parent schedule not found.", {
          code: "SCHEDULE_NOT_FOUND",
          retryable: false,
        });
      }
      activeSchedule = schedRow;
    }

    const userId = entry.user_id || activeSchedule.user_id;
    const projectId = entry.project_id || activeSchedule.project_id;

    const igAccount = await resolvePublishingAccount(client, {
      userId,
      projectId,
      entry,
      activeSchedule,
    });

    const { data: clipRow, error: clipErr } = await client
      .from("project_clips")
      .select("*")
      .eq("id", entry.clip_id)
      .eq("project_id", projectId)
      .maybeSingle();

    if (clipErr || !clipRow) {
      throw new MetaPublishError(
        `Clip metadata (${entry.clip_id}) not found in Supabase.`,
        {
          code: "CLIP_NOT_FOUND",
          retryable: false,
        },
      );
    }

    if (clipRow.upload_status !== "uploaded" || !clipRow.storage_key) {
      throw new MetaPublishError(
        `Clip "${clipRow.clip_name}" is not uploaded to R2 yet.`,
        {
          code: "CLIP_NOT_UPLOADED",
          retryable: false,
        },
      );
    }

    const validation = validateReelMedia({
      mimeType: clipRow.mime_type,
      duration: clipRow.duration,
      fileSize: clipRow.file_size,
      thumbnailMetadata: activeSchedule.thumbnail_metadata,
    });
    if (!validation.valid) {
      throw new MetaPublishError(validation.error, {
        code: "MEDIA_VALIDATION_FAILED",
        retryable: false,
      });
    }

    const r2Check = await checkR2ObjectExists(clipRow.storage_key);
    if (!r2Check.exists) {
      throw new MetaPublishError(
        r2Check.error || "Clip file is missing from R2 storage.",
        {
          code: "R2_MEDIA_MISSING",
          retryable: false,
        },
      );
    }

    const videoPresign = await generatePresignedGetUrl(
      clipRow.storage_key,
      PRESIGNED_GET_TTL_SECONDS,
    );

    if (!videoPresign.success || !videoPresign.url) {
      throw new MetaPublishError(
        videoPresign.error || "Failed to sign R2 video URL.",
        {
          code: "R2_PRESIGN_FAILED",
          retryable: true,
        },
      );
    }

    let coverUrl = null;
    if (activeSchedule.thumbnail_storage_key) {
      const thumbCheck = await checkR2ObjectExists(
        activeSchedule.thumbnail_storage_key,
      );
      if (thumbCheck.exists) {
        const thumbPresign = await generatePresignedGetUrl(
          activeSchedule.thumbnail_storage_key,
          PRESIGNED_GET_TTL_SECONDS,
        );
        if (thumbPresign.success && thumbPresign.url)
          coverUrl = thumbPresign.url;
      }
    }

    const resolvedCaption = resolveCaptionTemplate(
      activeSchedule.caption || "",
      {
        clipNo: entry.sequence,
        projectName: projectId,
      },
    );

    await updateScheduleEntry(entry.id, {
      instagram_account_id: igAccount.id,
      attempt_count: attemptCount,
      resolved_caption: resolvedCaption,
    });

    logPublishEvent("info", "publish_attempt_started", {
      entryId: entry.id,
      scheduleId: activeSchedule.id,
      clipId: entry.clip_id,
      sequence: entry.sequence,
      attemptCount,
    });

    let containerId = entry.container_id || null;
    if (containerId) {
      try {
        const existingStatus = await getContainerStatus({
          containerId,
          accessToken: igAccount.access_token,
        });
        if (existingStatus.statusCode === "PUBLISHED") {
          await updateScheduleEntry(entry.id, {
            status: "published",
            published_at: new Date().toISOString(),
            locked_at: null,
            locked_by: null,
            last_error_code: null,
            last_error_message: null,
          });
          await recalculateSubsequentScheduleEntries(activeSchedule.id, entry.sequence, new Date().toISOString());
          await syncScheduleCompletion(activeSchedule.id);
          return {
            success: true,
            status: "published",
            mediaId: entry.instagram_media_id || null,
          };
        }
        if (
          existingStatus.statusCode === "ERROR" ||
          existingStatus.statusCode === "EXPIRED"
        ) {
          containerId = null;
        }
      } catch {
        containerId = null;
      }
    }

    if (!containerId) {
      const created = await createReelsContainer({
        igUserId: igAccount.instagram_user_id,
        accessToken: igAccount.access_token,
        videoUrl: videoPresign.url,
        caption: resolvedCaption,
        coverUrl,
      });
      containerId = created.containerId;
      await updateScheduleEntry(entry.id, { container_id: containerId });
      logPublishEvent("info", "container_created", {
        entryId: entry.id,
        containerId,
      });
    }

    await waitForContainerReady({
      containerId,
      accessToken: igAccount.access_token,
    });

    const { mediaId } = await publishContainer({
      igUserId: igAccount.instagram_user_id,
      containerId,
      accessToken: igAccount.access_token,
    });

    const permalink = await getMediaPermalink({
      mediaId,
      accessToken: igAccount.access_token,
    });

    await updateScheduleEntry(entry.id, {
      status: "published",
      instagram_media_id: mediaId,
      instagram_permalink: permalink,
      published_at: new Date().toISOString(),
      last_error_code: null,
      last_error_message: null,
      next_retry_at: null,
      locked_at: null,
      locked_by: null,
    });

    await recalculateSubsequentScheduleEntries(activeSchedule.id, entry.sequence, new Date().toISOString());
    await syncScheduleCompletion(activeSchedule.id);
    logPublishEvent("info", "publish_succeeded", {
      entryId: entry.id,
      mediaId,
      hasPermalink: Boolean(permalink),
    });

    return { success: true, status: "published", mediaId, permalink };
  } catch (err) {
    const isMetaErr = err instanceof MetaPublishError;
    const errorCode = isMetaErr ? err.code : "UNEXPECTED_ERROR";
    const errorMessage = err?.message || "Unknown publishing error.";
    const retryable = isMetaErr ? err.retryable : false;
    const tokenExpired = isMetaErr ? err.tokenExpired : false;

    if (tokenExpired && entry.user_id) {
      const igAcc = await getConnectedInstagramAccountWithToken(
        entry.user_id,
        entry.instagram_account_id || null,
      ).catch(() => null);
      if (igAcc?.id) await markInstagramAccountStatus(igAcc.id, "expired");
      await pauseUserSchedules(entry.user_id, entry.instagram_account_id || igAcc?.id || null);
    }

    const shouldRetry = retryable && attemptCount < maxAttempts;
    const nextStatus = shouldRetry ? "retrying" : "failed";
    const nextRetryAt = shouldRetry ? computeNextRetryAt(attemptCount) : null;

    await updateScheduleEntry(entry.id, {
      status: nextStatus,
      attempt_count: attemptCount,
      last_error_code: errorCode,
      last_error_message: errorMessage,
      next_retry_at: nextRetryAt,
      locked_at: null,
      locked_by: null,
    });

    logPublishEvent("error", "publish_failed", {
      entryId: entry.id,
      errorCode,
      nextStatus,
      attemptCount,
      retryable,
    });
    return {
      success: false,
      status: nextStatus,
      error: errorMessage,
      errorCode,
    };
  }
};

/**
 * Async Step 1 (Cron): Claims a due entry, creates the Instagram media container,
 * saves container_id, sets status = 'processing', and returns immediately without polling.
 */
export const initiateAsyncPublish = async (entry, schedule = null) => {
  const client = getSupabaseClient();
  const attemptCount = (entry.attempt_count || 0) + 1;
  const maxAttempts = entry.max_attempts || MAX_DEFAULT_ATTEMPTS;

  try {
    let activeSchedule = schedule;
    if (!activeSchedule) {
      const { data: schedRow, error: schedErr } = await client
        .from("schedules")
        .select("*")
        .eq("id", entry.schedule_id)
        .single();
      if (schedErr || !schedRow) {
        throw new MetaPublishError("Parent schedule not found.", {
          code: "SCHEDULE_NOT_FOUND",
          retryable: false,
        });
      }
      activeSchedule = schedRow;
    }

    const userId = entry.user_id || activeSchedule.user_id;
    const projectId = entry.project_id || activeSchedule.project_id;

    const igAccount = await resolvePublishingAccount(client, {
      userId,
      projectId,
      entry,
      activeSchedule,
    });

    const { data: clipRow, error: clipErr } = await client
      .from("project_clips")
      .select("*")
      .eq("id", entry.clip_id)
      .eq("project_id", projectId)
      .maybeSingle();

    if (
      clipErr ||
      !clipRow ||
      clipRow.upload_status !== "uploaded" ||
      !clipRow.storage_key
    ) {
      throw new MetaPublishError(
        `Clip "${entry.clip_id}" is not uploaded to R2 yet.`,
        {
          code: "CLIP_NOT_UPLOADED",
          retryable: false,
        },
      );
    }

    const validation = validateReelMedia({
      mimeType: clipRow.mime_type,
      duration: clipRow.duration,
      fileSize: clipRow.file_size,
      thumbnailMetadata: activeSchedule.thumbnail_metadata,
    });
    if (!validation.valid) {
      throw new MetaPublishError(validation.error, {
        code: "MEDIA_VALIDATION_FAILED",
        retryable: false,
      });
    }

    const r2Check = await checkR2ObjectExists(clipRow.storage_key);
    if (!r2Check.exists) {
      throw new MetaPublishError(
        r2Check.error || "Clip file is missing from R2 storage.",
        {
          code: "R2_MEDIA_MISSING",
          retryable: false,
        },
      );
    }

    const videoPresign = await generatePresignedGetUrl(
      clipRow.storage_key,
      PRESIGNED_GET_TTL_SECONDS,
    );

    if (!videoPresign.success || !videoPresign.url) {
      throw new MetaPublishError(
        videoPresign.error || "Failed to sign R2 video URL.",
        {
          code: "R2_PRESIGN_FAILED",
          retryable: true,
        },
      );
    }

    let coverUrl = null;
    if (activeSchedule.thumbnail_storage_key) {
      const thumbCheck = await checkR2ObjectExists(
        activeSchedule.thumbnail_storage_key,
      );
      if (thumbCheck.exists) {
        const thumbPresign = await generatePresignedGetUrl(
          activeSchedule.thumbnail_storage_key,
          PRESIGNED_GET_TTL_SECONDS,
        );
        if (thumbPresign.success && thumbPresign.url)
          coverUrl = thumbPresign.url;
      }
    }

    const resolvedCaption = resolveCaptionTemplate(
      activeSchedule.caption || "",
      {
        clipNo: entry.sequence,
        projectName: projectId,
      },
    );

    // Prevent duplicate container creation if container_id already exists
    let containerId = entry.container_id || null;
    if (!containerId) {
      const created = await createReelsContainer({
        igUserId: igAccount.instagram_user_id,
        accessToken: igAccount.access_token,
        videoUrl: videoPresign.url,
        caption: resolvedCaption,
        coverUrl,
      });
      containerId = created.containerId;
    }

    await updateScheduleEntry(entry.id, {
      status: "processing",
      instagram_account_id: igAccount.id,
      container_id: containerId,
      attempt_count: attemptCount,
      resolved_caption: resolvedCaption,
      locked_at: null,
      locked_by: null,
    });

    logPublishEvent("info", "async_container_created", {
      entryId: entry.id,
      containerId,
    });
    return { success: true, status: "processing", containerId };
  } catch (err) {
    const isMetaErr = err instanceof MetaPublishError;
    const errorCode = isMetaErr ? err.code : "UNEXPECTED_ERROR";
    const errorMessage = err?.message || "Unknown publishing error.";
    const retryable = isMetaErr ? err.retryable : false;
    const tokenExpired = isMetaErr ? err.tokenExpired : false;

    if (tokenExpired && entry.user_id) {
      const igAcc = await getConnectedInstagramAccountWithToken(
        entry.user_id,
        entry.instagram_account_id || null,
      ).catch(() => null);
      if (igAcc?.id) await markInstagramAccountStatus(igAcc.id, "expired");
      await pauseUserSchedules(entry.user_id, entry.instagram_account_id || igAcc?.id || null);
    }

    const shouldRetry = retryable && attemptCount < maxAttempts;
    const nextStatus = shouldRetry ? "retrying" : "failed";
    const nextRetryAt = shouldRetry ? computeNextRetryAt(attemptCount) : null;

    await updateScheduleEntry(entry.id, {
      status: nextStatus,
      attempt_count: attemptCount,
      last_error_code: errorCode,
      last_error_message: errorMessage,
      next_retry_at: nextRetryAt,
      locked_at: null,
      locked_by: null,
    });

    logPublishEvent("error", "async_initiate_failed", {
      entryId: entry.id,
      errorCode,
      nextStatus,
    });
    return {
      success: false,
      status: nextStatus,
      error: errorMessage,
      errorCode,
    };
  }
};

/**
 * Async Step 2 (Cron): Polls an existing 'processing' entry's container_id.
 * - IN_PROGRESS: leaves as 'processing'
 * - FINISHED: publishes container, saves mediaId & permalink, marks 'published'
 * - ERROR / EXPIRED: handles retry/failure policy
 */
export const pollAndFinalizeProcessingEntry = async (entry) => {
  const attemptCount = entry.attempt_count || 1;
  const maxAttempts = entry.max_attempts || MAX_DEFAULT_ATTEMPTS;

  try {
    const igAccount = await resolvePublishingAccount(getSupabaseClient(), {
      userId: entry.user_id,
      projectId: entry.project_id,
      entry,
      activeSchedule: null,
    });

    const { statusCode, statusDetail, httpStatus, rawResponse } =
      await getContainerStatus({
        containerId: entry.container_id,
        accessToken: igAccount.access_token,
      });

    if (statusCode === "IN_PROGRESS") {
      return {
        success: true,
        status: "processing",
        containerId: entry.container_id,
      };
    }

    // if (statusCode === "ERROR") {
    //   throw new MetaPublishError(
    //     `Instagram container processing failed${statusDetail ? `: ${statusDetail}` : "."}`,
    //     {
    //       code: "CONTAINER_ERROR",
    //       retryable: false,
    //     },
    //   );
    // }

    if (statusCode === "EXPIRED") {
      await updateScheduleEntry(entry.id, { container_id: null });
      throw new MetaPublishError(
        "Instagram media container expired before publishing.",
        {
          code: "CONTAINER_EXPIRED",
          retryable: true,
        },
      );
    }

    if (statusCode === "ERROR") {
      logPublishEvent("error", "instagram_container_processing_error", {
        entryId: entry.id,
        containerId: entry.container_id,
        statusCode,
        statusDetail,
        httpStatus,
        rawResponse,
      });

      throw new MetaPublishError(
        `Instagram container processing failed: ${statusDetail || "No error details returned by Meta."}`,
        {
          code: "CONTAINER_ERROR",
          retryable: false,
        },
      );
    }

    let mediaId = entry.instagram_media_id || null;
    if (statusCode === "FINISHED" && !mediaId) {
      const published = await publishContainer({
        igUserId: igAccount.instagram_user_id,
        containerId: entry.container_id,
        accessToken: igAccount.access_token,
      });
      mediaId = published.mediaId;
    }

    const permalink = mediaId
      ? await getMediaPermalink({
          mediaId,
          accessToken: igAccount.access_token,
        })
      : null;

    await updateScheduleEntry(entry.id, {
      status: "published",
      instagram_media_id: mediaId,
      instagram_permalink: permalink,
      published_at: new Date().toISOString(),
      last_error_code: null,
      last_error_message: null,
      next_retry_at: null,
      locked_at: null,
      locked_by: null,
    });

    await recalculateSubsequentScheduleEntries(entry.schedule_id, entry.sequence, new Date().toISOString());
    await syncScheduleCompletion(entry.schedule_id);
    logPublishEvent("info", "async_publish_succeeded", {
      entryId: entry.id,
      mediaId,
    });
    return { success: true, status: "published", mediaId, permalink };
  } catch (err) {
    const isMetaErr = err instanceof MetaPublishError;
    const errorCode = isMetaErr ? err.code : "UNEXPECTED_ERROR";
    const errorMessage = err?.message || "Unknown polling error.";
    const retryable = isMetaErr ? err.retryable : false;

    const shouldRetry = retryable && attemptCount < maxAttempts;
    const nextStatus = shouldRetry ? "retrying" : "failed";
    const nextRetryAt = shouldRetry ? computeNextRetryAt(attemptCount) : null;

    await updateScheduleEntry(entry.id, {
      status: nextStatus,
      last_error_code: errorCode,
      last_error_message: errorMessage,
      next_retry_at: nextRetryAt,
      locked_at: null,
      locked_by: null,
    });

    logPublishEvent("error", "async_poll_failed", {
      entryId: entry.id,
      errorCode,
      nextStatus,
    });
    return {
      success: false,
      status: nextStatus,
      error: errorMessage,
      errorCode,
    };
  }
};
