-- Replies to customers that were written outside the CRM (Meta's inbox, the Instagram, WhatsApp Business or Telegram app)
-- are shown in the conversation too (inbox/outside.ts).
--
-- outside: this reply was written elsewhere; the platform reported it to us.
-- platform_ids: the platform's ids of everything sent for this reply, noted as each part goes out (a long text or a file
--   with a long caption is several messages there; external_id only has the last one). The platform reports our own
--   replies back as well, and these ids are how they are recognised.
ALTER TABLE messages ADD COLUMN outside boolean NOT NULL DEFAULT false;
ALTER TABLE messages ADD COLUMN platform_ids text[] NOT NULL DEFAULT '{}';
