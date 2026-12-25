-- Two-step sign-in (lib/twoStep.ts): a code from an app on the person's phone after the password.
CREATE TABLE two_step (
  user_id    bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  secret     text NOT NULL,               -- encrypted (lib/secrets.ts)
  enabled_at timestamptz,                 -- NULL while it is being set up
  last_step  bigint NOT NULL DEFAULT 0,   -- the 30-second step of the last code used: a code works once
  created_at timestamptz NOT NULL DEFAULT now()
);
-- For a lost phone; each works once.
CREATE TABLE two_step_recovery_codes (
  user_id   bigint NOT NULL REFERENCES two_step(user_id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at   timestamptz,
  PRIMARY KEY (user_id, code_hash)
);
-- "Don't ask again on this browser".
ALTER TABLE known_browsers ADD COLUMN trusted_until timestamptz;
