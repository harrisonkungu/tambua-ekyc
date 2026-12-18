-- Per-developer fraud-control policy (cut-offs for tampering, copy, substitution, deepfake, face match).
-- NULL means "use the recommended preset".
ALTER TABLE developers ADD COLUMN IF NOT EXISTS fraud_policy JSONB;
COMMENT ON COLUMN developers.fraud_policy IS 'Fraud-control policy JSON, normalised by normalizeFraudPolicy() in @idswyft/shared. NULL = recommended preset';
