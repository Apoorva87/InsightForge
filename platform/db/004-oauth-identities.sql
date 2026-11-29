CREATE TABLE edumentor_local.oauth_identities (
  issuer text NOT NULL,
  subject text NOT NULL,
  user_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  display_name text NOT NULL,
  PRIMARY KEY (issuer, subject)
);

REVOKE ALL ON edumentor_local.oauth_identities FROM PUBLIC;
