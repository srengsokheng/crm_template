-- Every payment on an invoice has a receipt with its own number (R-0001, …), taken when the payment is recorded.
-- Numbers are never used twice: removing a payment leaves a gap.
ALTER TABLE document_payments ADD COLUMN receipt_no text;

-- Payments recorded before receipts existed get numbers in the order they were recorded.
UPDATE document_payments p SET receipt_no = 'R-' || CASE WHEN n.no < 10000 THEN lpad(n.no::text, 4, '0') ELSE n.no::text END
FROM (SELECT id, row_number() OVER (PARTITION BY workspace_id ORDER BY created_at, id) AS no FROM document_payments) n WHERE n.id = p.id;
INSERT INTO document_counters (workspace_id, kind, last_no)
SELECT workspace_id, 'receipt', count(*)::int FROM document_payments GROUP BY workspace_id;

ALTER TABLE document_payments ALTER COLUMN receipt_no SET NOT NULL;
