DROP TRIGGER IF EXISTS jobs_au;
CREATE TRIGGER jobs_au AFTER UPDATE OF title, company, tags_text, location, description_snippet ON jobs BEGIN
  INSERT INTO jobs_fts(jobs_fts, rowid, title, company, tags_text, location, description_snippet)
  VALUES ('delete', old.rowid, old.title, old.company, old.tags_text, old.location, old.description_snippet);
  INSERT INTO jobs_fts(rowid, title, company, tags_text, location, description_snippet)
  VALUES (new.rowid, new.title, new.company, new.tags_text, new.location, new.description_snippet);
END;
