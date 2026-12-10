import { encodeIdSegment } from "./ids.js";

/** Shared body-building for the two commands that hit POST /api/v1/items/:id/publish. */
export function publishItem(ctx, itemId, { connectionId, scheduledAt } = {}) {
  const body = {};
  if (connectionId) body.connectionId = connectionId;
  if (scheduledAt !== undefined) body.scheduledAt = scheduledAt;
  return ctx.api("POST", `/api/v1/items/${encodeIdSegment(itemId)}/publish`, { body });
}
