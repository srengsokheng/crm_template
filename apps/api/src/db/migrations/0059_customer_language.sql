-- The language a customer gets their documents, emails and pages in. Empty: their company's, else the workspace's
-- (Settings → Quotes & invoices).
ALTER TABLE contacts ADD COLUMN language text CHECK (language IN ('en', 'km', 'both'));
ALTER TABLE companies ADD COLUMN language text CHECK (language IN ('en', 'km', 'both'));
