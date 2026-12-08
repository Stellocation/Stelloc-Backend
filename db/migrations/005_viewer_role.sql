-- PostgreSQL enum values cannot be safely removed once used.
ALTER TYPE member_role ADD VALUE IF NOT EXISTS 'viewer';
