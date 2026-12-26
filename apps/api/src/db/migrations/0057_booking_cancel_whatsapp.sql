-- The approved WhatsApp template a booking page sends when the team cancels a booking (the one for confirmations and
-- moves is booking_pages.whatsapp).
ALTER TABLE booking_pages ADD COLUMN whatsapp_cancel jsonb;
