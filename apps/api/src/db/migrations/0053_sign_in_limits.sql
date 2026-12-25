-- Wrong passwords per account (lib/signInLimit.ts). The key is a hash, so addresses people mistype aren't kept.
CREATE TABLE sign_in_tries (
  key     text PRIMARY KEY,
  tries   int NOT NULL,
  since   timestamptz NOT NULL DEFAULT now(),
  told_at timestamptz            -- when the owner was last emailed about it
);
-- Browsers in which an account signed in before. They have their own count, so a stranger who guesses passwords can't keep
-- the owner out.
CREATE TABLE known_browsers (
  token_hash   text NOT NULL,
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (token_hash, user_id)   -- several people may share a computer
);
CREATE INDEX known_browsers_user ON known_browsers (user_id);
