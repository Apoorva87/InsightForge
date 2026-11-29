# InsightForge Members and Google sign-in

| HTTP check from `platform` | Result |
| --- | --- |
| `node --test tests/m2a.test.js` | 5 passed, 1 PostgreSQL-only check skipped |
| `EDUMENTOR_TEST_POSTGRES=1 node --test tests/m2a.test.js` | 6 passed |

The HTTP suite uses signed-in local OIDC accounts to check admin-only membership and invitation lists, academy-specific roles, invitation issuance, expiry and revocation, role changes, and member removal. Role changes affect existing sessions. A revoked invitation cannot be accepted. Removing an academy member revokes their access and preserves historical records. PostgreSQL accepts one of two simultaneous admin demotions and refuses the other with 409.

`GET /api/academies` continues to return roles for each academy the signed-in person can access. Members lists show the provider-verified email after the member signs in on the upgraded server. Migration `011-members.sql` keeps that address in the private identity schema and indexes pending invitations by academy.

The Google authorization request sets `prompt=select_account`. The local OIDC callback, return path, invitation acceptance and sign-out passed. The live Google round trip and browser Members page remain part of the integration walkthrough.
