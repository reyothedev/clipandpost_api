import {
  isR2Configured,
  verifyR2Bucket,
  buildThumbnailStorageKey,
  generatePresignedPutUrl,
  deleteClipR2File,
  deleteProjectR2Files,
} from "../services/storage/r2.service.js";
import {
  persistClipMetadata,
  fetchProjectClipsMetadata,
  deleteClipMetadata,
  deleteProjectClipsMetadata,
} from "../services/supabase/db.service.js";
import { isSupabaseConfigured } from "../config/supabase.js";

export const getUploadStatus = async (req, res, next) => {
  try {
    const projectId = req.query.projectId || null;
    const r2 = await verifyR2Bucket();
    const uploadedClips = projectId
      ? await fetchProjectClipsMetadata(projectId, req.userId)
      : [];

    return res.json({
      success: true,
      r2Configured: isR2Configured(),
      supabaseConfigured: isSupabaseConfigured(),
      isR2Ready: Boolean(r2?.isConfigured && r2?.bucketExists),
      bucket: r2,
      uploadedClips,
    });
  } catch (err) {
    return next(err);
  }
};

export const presignUpload = async (req, res, next) => {
  try {
    const {
      type = "clip",
      projectId,
      clipId,
      mimeType,
      fileSize,
    } = req.body || {};
    if (!projectId) {
      return res
        .status(400)
        .json({ success: false, error: "projectId is required." });
    }

    if (type === "thumbnail") {
      const ext =
        mimeType === "image/png"
          ? "png"
          : mimeType === "image/webp"
            ? "webp"
            : "jpg";
      const storageKey = buildThumbnailStorageKey(req.userId, projectId, ext);
      const result = await generatePresignedPutUrl({
        userId: req.userId,
        projectId,
        storageKey,
        mimeType: mimeType || "image/jpeg",
      });
      if (!result.isConfigured || !result.uploadUrl) {
        return res.status(500).json({
          success: false,
          error: result.error || "Failed to presign thumbnail.",
        });
      }
      return res.json({ success: true, ...result });
    }

    if (!clipId) {
      return res
        .status(400)
        .json({ success: false, error: "clipId is required for clip upload." });
    }

    const result = await generatePresignedPutUrl({
      userId: req.userId,
      projectId,
      clipId,
      mimeType: mimeType || "video/mp4",
    });

    if (!result.isConfigured || !result.uploadUrl) {
      return res.status(500).json({
        success: false,
        error: result.error || "Failed to presign clip upload.",
      });
    }

    return res.json({ success: true, fileSize, ...result });
  } catch (err) {
    return next(err);
  }
};

export const completeUpload = async (req, res, next) => {
  try {
    const {
      clipId,
      projectId,
      clipName,
      storageKey,
      fileSize,
      duration,
      mimeType,
    } = req.body || {};
    if (!clipId || !projectId || !storageKey) {
      return res.status(400).json({
        success: false,
        error: "clipId, projectId, and storageKey are required.",
      });
    }

    const result = await persistClipMetadata({
      id: clipId,
      userId: req.userId,
      projectId,
      clipName,
      storageKey,
      fileSize,
      duration,
      mimeType,
    });

    return res.json(result);
  } catch (err) {
    return next(err);
  }
};

export const deleteUpload = async (req, res, next) => {
  try {
    const { projectId, clipId, storageKey, knownStorageKeys } = req.body || {};
    if (clipId) {
      if (storageKey) await deleteClipR2File(storageKey);
      const result = await deleteClipMetadata(clipId, req.userId);
      return res.json(result);
    }

    if (projectId) {
      await deleteProjectR2Files(req.userId, projectId, knownStorageKeys || []);
      const result = await deleteProjectClipsMetadata(projectId, req.userId);
      return res.json(result);
    }

    return res
      .status(400)
      .json({ success: false, error: "projectId or clipId is required." });
  } catch (err) {
    return next(err);
  }
};
