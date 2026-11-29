-- Verified addresses belong to identities and stay outside authenticated storage.
ALTER TABLE edumentor_local.oauth_identities
  ADD COLUMN verified_email text CHECK (verified_email = lower(verified_email));

CREATE INDEX invitations_pending_academy
  ON edumentor_local.invitations (academy_id, expires_at, id)
  WHERE revoked_at IS NULL AND accepted_at IS NULL;
