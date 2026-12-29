-- Skill records created from the built-in catalog of skill templates, which
-- is gone from the code. What a template installed is an ordinary uploaded
-- skill from here on: same folder, same rules, only the label changes.
UPDATE "Skill" SET "source" = 'upload' WHERE "source" = 'catalog';
