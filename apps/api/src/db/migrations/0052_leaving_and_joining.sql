-- Invitation links stop working after a while; those sent before this get two weeks from now.
ALTER TABLE memberships ADD COLUMN invite_expires_at timestamptz;
UPDATE memberships SET invite_expires_at = now() + interval '14 days' WHERE status = 'invited';

-- People whose access was turned off no longer get the team's notifications on Telegram.
DELETE FROM user_telegram ut USING memberships m
  WHERE m.workspace_id = ut.workspace_id AND m.user_id = ut.user_id AND m.status = 'disabled';
