CREATE TABLE notification_preferences (
  organization_id UUID NOT NULL REFERENCES organizations(id),
  member_id UUID NOT NULL REFERENCES members(id),
  channel TEXT NOT NULL CHECK (channel IN ('in_app','email','sms')),
  destination TEXT,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (organization_id, member_id, channel)
);
CREATE TABLE notification_jobs (
  id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES organizations(id),
  member_id UUID NOT NULL REFERENCES members(id),
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN
    ('approval_requested','approval_rejected','allocation_expired','settlement_confirmed')),
  channel TEXT NOT NULL CHECK (channel IN ('in_app','email','sms')),
  destination TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued','delivering','delivered','failed','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 5),
  next_attempt_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (organization_id, member_id, event_id, channel)
);
CREATE INDEX notification_jobs_due_idx ON notification_jobs(status, next_attempt_at)
  WHERE status='queued';
CREATE INDEX notification_jobs_inbox_idx ON notification_jobs(organization_id, member_id, created_at DESC);