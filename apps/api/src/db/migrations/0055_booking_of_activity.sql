-- The booking behind a meeting is now looked up wherever activities are listed, edited or deleted.
CREATE INDEX bookings_activity ON bookings (activity_id);
