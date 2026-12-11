-- Display details for sharing screens. All nullable: rows written before this
-- migration keep working and simply show no name or email.
-- Member email and name are copied from the Identity user when they accept.
ALTER TABLE locker_members ADD COLUMN email TEXT;
ALTER TABLE locker_members ADD COLUMN display_name TEXT;
-- The owner's Identity display name, refreshed when the owner reads or writes
-- their own locker. It is not part of the locker state and never bumps version.
ALTER TABLE lockers ADD COLUMN owner_name TEXT;
