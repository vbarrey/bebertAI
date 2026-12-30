-- SQLite ignores the DEFAULT 1 of an INTEGER PRIMARY KEY: an insert without id would add a second pipeline row.
CREATE TRIGGER "PipelineParameters_single_row" BEFORE INSERT ON "PipelineParameters"
WHEN NEW."id" IS NOT 1
BEGIN
    SELECT RAISE(ABORT, 'PipelineParameters has a single row: id 1');
END;
