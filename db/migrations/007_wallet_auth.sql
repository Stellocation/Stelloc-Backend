CREATE TABLE wallet_auth_challenges (
 id UUID PRIMARY KEY,
 organization_id UUID NOT NULL, member_id UUID NOT NULL, wallet_address TEXT NOT NULL,
 message TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
 consumed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 FOREIGN KEY(organization_id,member_id) REFERENCES members(organization_id,id) ON DELETE CASCADE
);
CREATE TABLE wallet_auth_sessions (
 token_hash TEXT PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 organization_id UUID NOT NULL, member_id UUID NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 FOREIGN KEY(organization_id,member_id) REFERENCES members(organization_id,id) ON DELETE CASCADE
);
CREATE INDEX challenges_expiry_idx ON wallet_auth_challenges(expires_at) WHERE consumed_at IS NULL;
CREATE INDEX sessions_active_idx ON wallet_auth_sessions(organization_id,member_id,expires_at) WHERE revoked_at IS NULL;
