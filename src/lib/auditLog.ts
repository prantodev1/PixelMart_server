import type { Request } from "express";
import { AuditLogModel, type AuditTargetType } from "../models/AuditLog.model.js";

const MAX_SHORT_TEXT = 180;
const MAX_SUMMARY_TEXT = 500;
const MAX_IP_TEXT = 64;
const MAX_USER_AGENT_TEXT = 255;

function truncateText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

export interface RecordAuditInput {
  actorId: string;
  actorEmail: string;
  actorName: string;
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  targetLabel: string;
  summary: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Persists an admin action. Audit logging is best-effort so an audit write failure
 * never rolls back an already completed moderation action, but it is always surfaced
 * in server logs for investigation.
 */
export async function recordAdminAudit(input: RecordAuditInput): Promise<boolean> {
  try {
    await AuditLogModel.create({
      actorId: input.actorId,
      actorEmail: truncateText(input.actorEmail, MAX_SHORT_TEXT).toLowerCase(),
      actorName: truncateText(input.actorName, MAX_SHORT_TEXT),
      action: truncateText(input.action, 80),
      targetType: input.targetType,
      targetId: truncateText(input.targetId, 120),
      targetLabel: truncateText(input.targetLabel, MAX_SHORT_TEXT),
      summary: truncateText(input.summary, MAX_SUMMARY_TEXT),
      metadata: input.metadata ?? {},
      ipAddress: truncateText(input.ipAddress, MAX_IP_TEXT),
      userAgent: truncateText(input.userAgent, MAX_USER_AGENT_TEXT),
    });
    return true;
  } catch (error) {
    console.error(
      "[audit] Failed to record admin action:",
      error instanceof Error ? error.message : "Unknown audit persistence error"
    );
    return false;
  }
}

export async function auditAdminAction(
  req: Request,
  input: {
    action: string;
    targetType: AuditTargetType;
    targetId: string;
    targetLabel: string;
    summary: string;
    metadata?: Record<string, unknown>;
  }
): Promise<boolean> {
  if (!req.user) return false;
  return recordAdminAudit({
    actorId: req.user.id,
    actorEmail: req.user.email,
    actorName: req.user.name,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    targetLabel: input.targetLabel,
    summary: input.summary,
    metadata: input.metadata,
    ipAddress: req.ip || req.socket?.remoteAddress || "",
    userAgent: req.get("user-agent") || "",
  });
}
