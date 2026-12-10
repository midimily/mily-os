/** Health is independent of onboarding, maintenance and incident workflow. */
export type HealthStatus = 'healthy' | 'degraded' | 'unavailable' | 'unknown';

/** Administrative onboarding lifecycle; paused never means recovered. */
export type BusinessLifecycle =
  | 'pending' | 'validating' | 'monitoring' | 'maintenance' | 'paused' | 'archived';

/** Quality of the observation, not the outcome of the monitored check. */
export type EvidenceQuality = 'valid' | 'invalid' | 'clock_skew';

/** Server-configured expectation; TTL is never taken from a reporting client. */
export interface ExpectedCheck {
  id: string;
  required: boolean;
  critical: boolean;
  applicable: boolean;
  ttlMs: number;
}

/** One already-scoped, validated latest observation per check. Times are UTC epoch ms. */
export interface CheckObservation {
  checkId: string;
  observedAt: number;
  receivedAt: number;
  quality: EvidenceQuality;
  outcome: 'pass' | 'fail';
  evidenceId: string;
}

/** Evidence reference is resolved through current authorization before disclosure. */
export interface EvidenceReference {
  id: string;
  businessId: string;
  environmentId: string;
  resourceIds: readonly string[];
  observedAt: number;
  receivedAt: number;
  validUntil: number;
  sha256: string;
  source: string;
  redactionVersion: string;
}

/** Wire payloads are summaries only; no arbitrary log, SQL or command fields. */
export interface SemanticPayloads {
  heartbeat: { sequence: number };
  task: {
    task_key: string;
    last_heartbeat_at: number | null;
    last_success_at: number | null;
    backlog: number;
    oldest_pending_age_seconds: number | null;
  };
  business_result: {
    operation_key: string;
    status: 'accepted' | 'processing' | 'completed' | 'failed' | 'unknown';
    error_category: string | null;
  };
  dependency: {
    dependency_key: string;
    result: 'ok' | 'network' | 'authentication' | 'permission' | 'rate_limit' | 'timeout' | 'business_error' | 'unknown';
  };
  backup: {
    last_success_at: number | null;
    offsite_copy: 'verified' | 'missing' | 'unknown';
    last_restore_verified_at: number | null;
  };
}

/** Discriminated union ties each kind to exactly one payload schema. */
export type SemanticEvent = {
  [K in keyof SemanticPayloads]: {
    event_id: string;
    resource_id: string;
    kind: K;
    observed_at: number;
    quality: EvidenceQuality;
    payload: SemanticPayloads[K];
  }
}[keyof SemanticPayloads];

/** Draft v1 batch. Business and environment come from authenticated installation identity. */
export interface IngestBatch {
  schema_version: 1;
  adapter_id: string;
  adapter_version: string;
  installation_id: string;
  boot_id: string;
  sequence: number;
  sent_at: number;
  events: SemanticEvent[];
}

/** A receipt can only be emitted after durable ingestion; no receiver exists yet. */
export interface IngestReceipt {
  accepted: string[];
  duplicate: string[];
  rejected: { event_id: string; code: 'invalid' | 'scope_denied' | 'id_conflict' }[];
}
