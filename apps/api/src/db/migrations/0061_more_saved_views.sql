-- Saved views on the lists of products, of quotes and invoices, and of activities too.
ALTER TABLE saved_views DROP CONSTRAINT saved_views_entity;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_entity
  CHECK (entity_type IN ('lead', 'deal', 'contact', 'company', 'product', 'document', 'activity'));
