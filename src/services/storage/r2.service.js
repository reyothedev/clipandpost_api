import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  HeadBucketCommand,
  ListBucketsCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "../../config/env.js";

let cachedR2Client = null;

export const isR2Configured = () => {
  return Boolean(
    (config.r2.accountId || config.r2.endpoint) &&
    config.r2.bucketName &&
    config.r2.accessKeyId &&
    config.r2.secretAccessKey,
  );
};

export const getR2Client = () => {
  if (cachedR2Client) return cachedR2Client;

  const {
    accountId,
    accessKeyId,
    secretAccessKey,
    endpoint: rawEndpoint,
  } = config.r2;
  const endpoint =
    rawEndpoint ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : null);

  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "Cloudflare R2 is not fully configured in backend environment.",
    );
  }

  cachedR2Client = new S3Client({
    region: "auto",
    endpoint,
    credentials: {
      accessKeyId: accessKeyId.trim(),
      secretAccessKey: secretAccessKey.trim(),
    },
  });

  return cachedR2Client;
};

export const verifyR2Bucket = async () => {
  if (!isR2Configured()) {
    return {
      isConfigured: false,
      bucketExists: false,
      bucketName: config.r2.bucketName || null,
      availableBuckets: [],
      x: config.r2.accountId,
      error: "Cloudflare R2 credentials are missing in backend environment. xx",
    };
  }

  const bucketName = config.r2.bucketName;
  try {
    const client = getR2Client();
    await client.send(new HeadBucketCommand({ Bucket: bucketName }));
    return {
      isConfigured: true,
      bucketExists: true,
      bucketName,
      availableBuckets: [],
      error: null,
    };
  } catch (err) {
    let availableBuckets = [];
    try {
      const listRes = await getR2Client().send(new ListBucketsCommand({}));
      availableBuckets = (listRes.Buckets || [])
        .map((b) => b.Name)
        .filter(Boolean);
    } catch {
      // ignore
    }
    return {
      isConfigured: true,
      bucketExists: false,
      bucketName,
      availableBuckets,
      error:
        err.message || `Failed to verify Cloudflare R2 bucket "${bucketName}".`,
    };
  }
};

export const buildClipStorageKey = (userId, projectId, clipId) => {
  const sanitize = (val) => String(val || "").replace(/[^a-zA-Z0-9_-]/g, "_");
  return `clipandpost/${sanitize(userId) || "anonymous_user"}/${sanitize(projectId) || "default_project"}/${sanitize(clipId) || "clip"}.mp4`;
};

export const buildThumbnailStorageKey = (userId, projectId, ext = "jpg") => {
  const sanitize = (val) => String(val || "").replace(/[^a-zA-Z0-9_-]/g, "_");
  const cleanExt =
    String(ext || "jpg")
      .replace(/[^a-zA-Z0-9]/g, "")
      .toLowerCase() || "jpg";
  return `clipandpost/${sanitize(userId) || "anonymous_user"}/${sanitize(projectId) || "default_project"}/thumbnails/cover_${Date.now()}.${cleanExt}`;
};

export const buildLinkBioAssetKey = (userId, pageId, assetType = "avatar", ext = "jpg") => {
  const sanitize = (val) => String(val || "").replace(/[^a-zA-Z0-9_-]/g, "_");
  const cleanType = sanitize(assetType) || "asset";
  const cleanExt =
    String(ext || "jpg")
      .replace(/[^a-zA-Z0-9]/g, "")
      .toLowerCase() || "jpg";
  const rand = Math.random().toString(36).slice(2, 8);
  return `clipandpost/${sanitize(userId) || "anonymous_user"}/link_in_bio/${sanitize(pageId) || "draft"}/${cleanType}_${Date.now()}_${rand}.${cleanExt}`;
};

export const generatePresignedPutUrl = async ({
  userId,
  projectId,
  clipId,
  storageKey: customStorageKey,
  mimeType = "video/mp4",
  expiresIn = 900,
}) => {
  const storageKey =
    customStorageKey || buildClipStorageKey(userId, projectId, clipId);
  if (!isR2Configured()) {
    return {
      isConfigured: false,
      storageKey,
      uploadUrl: null,
      error: "Cloudflare R2 is not configured.",
    };
  }

  try {
    const client = getR2Client();
    const bucket = config.r2.bucketName;
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: storageKey,
      ContentType: mimeType,
    });
    const uploadUrl = await getSignedUrl(client, command, { expiresIn });
    return {
      isConfigured: true,
      storageKey,
      uploadUrl,
      bucket,
      method: "PUT",
      headers: { "Content-Type": mimeType },
    };
  } catch (err) {
    return {
      isConfigured: true,
      storageKey,
      uploadUrl: null,
      error: err.message,
    };
  }
};

export const checkR2ObjectExists = async (storageKey) => {
  if (!storageKey) return { exists: false, error: "Storage key is required." };
  if (!isR2Configured())
    return { exists: false, error: "Cloudflare R2 is not configured." };

  const cleanKey = String(storageKey).replace(/^\/+/, "");
  try {
    const head = await getR2Client().send(
      new HeadObjectCommand({ Bucket: config.r2.bucketName, Key: cleanKey }),
    );
    return {
      exists: true,
      contentLength: head.ContentLength,
      contentType: head.ContentType,
    };
  } catch (err) {
    const status = err?.$metadata?.httpStatusCode;
    if (
      status === 404 ||
      err?.name === "NotFound" ||
      err?.name === "NoSuchKey"
    ) {
      return {
        exists: false,
        error: `Media object not found in R2 (${cleanKey}).`,
      };
    }
    console.warn(`[checkR2ObjectExists] HeadObject warning for ${cleanKey}:`, err?.message);
    return {
      exists: true,
      warning: err?.message || "HeadObject check skipped.",
    };
  }
};

export const generatePresignedGetUrl = async (
  storageKey,
  expiresIn = 3600,
  { responseContentType = null } = {},
) => {
  if (!storageKey) return { success: false, error: "Storage key is required." };

  if (config.r2.publicUrl) {
    const base = config.r2.publicUrl.trim().replace(/\/+$/, "");
    const encodedKey = String(storageKey)
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    return { success: true, url: `${base}/${encodedKey}`, expiresIn: null, isPublic: true };
  }

  if (!isR2Configured())
    return { success: false, error: "Cloudflare R2 is not configured." };

  try {
    const commandInput = {
      Bucket: config.r2.bucketName,
      Key: storageKey,
    };
    if (responseContentType) {
      commandInput.ResponseContentType = responseContentType;
    }
    const command = new GetObjectCommand(commandInput);
    const url = await getSignedUrl(getR2Client(), command, { expiresIn });
    return { success: true, url, expiresIn, isPublic: false };
  } catch (err) {
    return {
      success: false,
      error: err?.message || "Failed to generate presigned R2 GET URL.",
    };
  }
};

export const deleteClipR2File = async (storageKey) => {
  if (!isR2Configured() || !storageKey) return { success: false };
  try {
    await getR2Client().send(
      new DeleteObjectCommand({
        Bucket: config.r2.bucketName,
        Key: storageKey,
      }),
    );
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
};

export const deleteProjectR2Files = async (
  userId,
  projectId,
  knownStorageKeys = [],
) => {
  if (!isR2Configured())
    return { success: false, deletedCount: 0, error: "R2 not configured." };
  try {
    const client = getR2Client();
    const bucket = config.r2.bucketName;
    const keysToDelete = new Set((knownStorageKeys || []).filter(Boolean));
    const sanitize = (val) => String(val || "").replace(/[^a-zA-Z0-9_-]/g, "_");
    const prefix = `clipandpost/${sanitize(userId) || "anonymous_user"}/${sanitize(projectId) || "default_project"}/`;

    let continuationToken;
    do {
      const listRes = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      (listRes.Contents || []).forEach((obj) => {
        if (obj.Key) keysToDelete.add(obj.Key);
      });
      continuationToken = listRes.IsTruncated
        ? listRes.NextContinuationToken
        : undefined;
    } while (continuationToken);

    if (keysToDelete.size === 0) return { success: true, deletedCount: 0 };

    const keyArray = Array.from(keysToDelete);
    let totalDeleted = 0;
    for (let i = 0; i < keyArray.length; i += 1000) {
      const chunk = keyArray.slice(i, i + 1000).map((k) => ({ Key: k }));
      await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: { Objects: chunk, Quiet: true },
        }),
      );
      totalDeleted += chunk.length;
    }
    return { success: true, deletedCount: totalDeleted };
  } catch (err) {
    return { success: false, deletedCount: 0, error: err.message };
  }
};
