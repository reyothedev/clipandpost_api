import {
  claimDueScheduleEntries,
  claimSingleScheduleEntry,
} from "../services/supabase/db.service.js";
import { publishClaimedEntry } from "../services/publishing/publishing.service.js";

export const publishNow = async (req, res, next) => {
  try {
    console.log("1");

    const { entryId } = req.body || {};
    if (!entryId) {
      return res
        .status(400)
        .json({ success: false, error: "entryId is required." });
    }
    console.log(2);

    const workerId = `manual_${Date.now()}`;
    const claim = await claimSingleScheduleEntry(entryId, req.userId, workerId);
    if (!claim.claimed) {
      return res.status(409).json({
        success: false,
        error: claim.error || "Could not claim entry for publishing.",
      });
    }

    console.log(3);

    const result = await publishClaimedEntry(claim.entry, claim.schedule);
    if (!result.success) {
      return res.status(422).json({
        success: false,
        status: result.status,
        error: result.error,
        errorCode: result.errorCode,
      });
    }

    console.log(4);

    return res.json({
      success: true,
      status: result.status,
      mediaId: result.mediaId,
      permalink: result.permalink || null,
    });
  } catch (err) {
    console.log(5);

    console.log(err);
    return next(err);
  }
};

export const runCronPublish = async (req, res, next) => {
  const workerId = `worker_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const claimedEntries = await claimDueScheduleEntries(workerId, 5);
    const results = [];

    for (const entry of claimedEntries) {
      const outcome = await publishClaimedEntry(entry);
      results.push({
        entryId: entry.id,
        clipId: entry.clip_id,
        sequence: entry.sequence,
        ...outcome,
      });
    }

    return res.json({
      success: true,
      workerId,
      processed: results.length,
      results,
    });
  } catch (err) {
    return next(err);
  }
};
