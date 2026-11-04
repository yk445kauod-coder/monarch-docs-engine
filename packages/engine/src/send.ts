/**
 * The send gate — the product's promise, expressed as a pure decision.
 *
 * A document only leaves the building when its audit verdict is `ok`. A
 * `review` verdict can be released by an explicit human acknowledgement, and
 * that acknowledgement is carried back to the caller so it can be recorded.
 * A `blocked` verdict is never releasable: a document with a wrong total or a
 * missing client must be fixed, not waved through.
 */
import type { AuditFinding, AuditVerdict } from '@monarch/schema';

export type SendBlockReason =
  | 'blocked_verdict'
  | 'review_unacknowledged';

export interface SendDecision {
  allowed: boolean;
  verdict: AuditVerdict;
  reason?: SendBlockReason;
  /** Findings a human must look at before a review verdict can be released. */
  blocking: AuditFinding[];
}

export interface SendGateInput {
  verdict: AuditVerdict;
  findings: AuditFinding[];
  /** A human has seen the warnings and accepts them. */
  acknowledge?: boolean;
}

export function decideSend(input: SendGateInput): SendDecision {
  const { verdict, findings } = input;

  if (verdict === 'ok') return { allowed: true, verdict, blocking: [] };

  if (verdict === 'blocked') {
    return {
      allowed: false,
      verdict,
      reason: 'blocked_verdict',
      blocking: findings.filter((f) => f.level === 'error'),
    };
  }

  if (input.acknowledge) return { allowed: true, verdict, blocking: [] };

  return {
    allowed: false,
    verdict,
    reason: 'review_unacknowledged',
    blocking: findings.filter((f) => f.level === 'warn'),
  };
}
