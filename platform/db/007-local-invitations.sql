ALTER TABLE edumentor_local.oauth_identities DROP COLUMN display_name;

CREATE TABLE edumentor_local.identity_mode (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mode text NOT NULL CHECK (mode IN ('fixtures', 'google'))
);

CREATE TABLE edumentor_local.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  academy_id uuid NOT NULL REFERENCES public.academies,
  issuer text NOT NULL,
  email text NOT NULL CHECK (email = lower(email)),
  roles text[] NOT NULL CHECK (cardinality(roles) > 0 AND roles <@ ARRAY['admin','publisher','educator','learner']),
  invited_by uuid REFERENCES public.users,
  expires_at timestamptz NOT NULL DEFAULT (transaction_timestamp() + interval '7 days'),
  accepted_by uuid REFERENCES public.users,
  accepted_at timestamptz,
  revoked_at timestamptz,
  CHECK ((accepted_by IS NULL) = (accepted_at IS NULL))
);

CREATE INDEX invitations_account ON edumentor_local.invitations (issuer, email);
REVOKE ALL ON edumentor_local.identity_mode, edumentor_local.invitations FROM PUBLIC;
