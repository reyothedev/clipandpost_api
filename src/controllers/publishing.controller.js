import {
  claimDueScheduleEntries,
  claimSingleScheduleEntry,
  fetchProcessingEntriesWithContainers
} from '../services/supabase/db.service.js';
import {
  publishClaimedEntry,
  initiateAsyncPublish,
  pollAndFinalizeProcessingEntry
} from '../services/publishing/publishing.service.js';

export const publishNow = async (req, res, next) => {
  try {
    const { entryId } = req.body || {};
    if (!entryId) {
      return res.status(400).json({ success: false, error: 'entryId is required.' });
    }

    const workerId = `manual_${Date.now()}`;
    const claim = await claimSingleScheduleEntry(entryId, req.userId, workerId);
    if (!claim.claimed) {
      return res.status(409).json({
        success: false,
        error: claim.error || 'Could not claim entry for publishing.'
      });
    }

    const result = await publishClaimedEntry(claim.entry, claim.schedule);
    if (!result.success) {
      return res.status(422).json({
        success: false,
        status: result.status,
        error: result.error,
        errorCode: result.errorCode
      });
    }

    return res.json({
      success: true,
      status: result.status,
      mediaId: result.mediaId,
      permalink: result.permalink || null
    });
  } catch (err) {
    return next(err);
  }
};

export const runCronPublish = async (req, res, next) => {
  const workerId = `worker_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const finalizedResults = [];
    const initiatedResults = [];

    // Phase 1: Poll existing 'processing' entries with container_id
    const processingEntries = await fetchProcessingEntriesWithContainers(5);
    for (const entry of processingEntries) {
      const outcome = await pollAndFinalizeProcessingEntry(entry);
      finalizedResults.push({
        entryId: entry.id,
        clipId: entry.clip_id,
        sequence: entry.sequence,
        ...outcome
      });
    }

    // Phase 2: Claim due entries and create containers asynchronously
    const claimedEntries = await claimDueScheduleEntries(workerId, 5);
    for (const entry of claimedEntries) {
      const outcome = await initiateAsyncPublish(entry);
      initiatedResults.push({
        entryId: entry.id,
        clipId: entry.clip_id,
        sequence: entry.sequence,
        ...outcome
      });
    }

    return res.json({
      success: true,
      workerId,
      polled: finalizedResults.length,
      initiated: initiatedResults.length,
      finalizedResults,
      initiatedResults
    });
  } catch (err) {
    return next(err);
  }
};
