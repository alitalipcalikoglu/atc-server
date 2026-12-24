-- A name typed at the sign-in that is no account was kept as it was typed (a password typed into the
-- wrong field among them). New attempts write a fixed mark for such names; this does it for the
-- rows that are there. Successful sign-ins always name an account and are left as they are.
UPDATE `login_attempt` SET `username` = '?' WHERE `ok` = 0 AND `username` NOT IN (SELECT `username` FROM `user`);
