-- Over HTTPS the session cookie gets the `__Host-` name from here on. A session that is open now
-- still comes under the old name once and is moved; one opened after this moment never does, so a
-- cookie somebody else put under the old name opens nothing.
INSERT OR IGNORE INTO `setting` (`key`, `value`, `updated_at`)
VALUES ('host_cookie_since', json_quote(strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
