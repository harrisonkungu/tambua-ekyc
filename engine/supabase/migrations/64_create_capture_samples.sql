-- Consented data capture for building and evaluating anti-spoofing / ID recognition models.
-- A developer creates a time-limited collection link; volunteers open it on a phone, give
-- consent, and upload labelled samples (genuine, or one of several attack types). Volunteers
-- are pseudonymous (a random id kept in their browser) and can delete their own samples.

CREATE TABLE IF NOT EXISTS capture_campaigns (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  developer_id  uuid NOT NULL REFERENCES developers(id) ON DELETE CASCADE,
  label         text NOT NULL DEFAULT '',
  token_hash    text NOT NULL UNIQUE,
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS capture_samples (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id     uuid NOT NULL REFERENCES capture_campaigns(id) ON DELETE CASCADE,
  developer_id    uuid NOT NULL REFERENCES developers(id) ON DELETE CASCADE,
  contributor_id  uuid NOT NULL,
  item_kind       text NOT NULL CHECK (item_kind IN ('id_front', 'id_back', 'selfie')),
  label           text NOT NULL CHECK (label IN ('bona_fide', 'print', 'screen_replay', 'photocopy', 'mask', 'other')),
  card_type       text CHECK (card_type IS NULL OR card_type IN ('maisha', 'gen2', 'other')),
  file_path       text NOT NULL,
  mime_type       text NOT NULL,
  file_size       integer NOT NULL,
  consent_version text NOT NULL,
  consent_at      timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS capture_samples_campaign_idx ON capture_samples (campaign_id);
CREATE INDEX IF NOT EXISTS capture_samples_developer_idx ON capture_samples (developer_id, label);
CREATE INDEX IF NOT EXISTS capture_samples_contributor_idx ON capture_samples (campaign_id, contributor_id);
