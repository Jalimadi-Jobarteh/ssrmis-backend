-- Hand-written guards that Prisma's schema language cannot express.
-- They protect the data even if application code has a bug (defence in depth).

-- 1) Audit logs and request history are APPEND-ONLY: any UPDATE, DELETE or TRUNCATE is refused by the database itself.
CREATE OR REPLACE FUNCTION ssrmis_block_modification() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AuditLog_append_only"
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION ssrmis_block_modification();
CREATE TRIGGER "AuditLog_no_truncate"
  BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION ssrmis_block_modification();

CREATE TRIGGER "RequestHistory_append_only"
  BEFORE UPDATE OR DELETE ON "RequestHistory"
  FOR EACH ROW EXECUTE FUNCTION ssrmis_block_modification();
CREATE TRIGGER "RequestHistory_no_truncate"
  BEFORE TRUNCATE ON "RequestHistory"
  FOR EACH STATEMENT EXECUTE FUNCTION ssrmis_block_modification();

-- 2) Role/department consistency: STAFF must belong to a department; STUDENT and ADMIN must not.
ALTER TABLE "User" ADD CONSTRAINT "User_role_department_consistent"
  CHECK (
    ("role" = 'STAFF' AND "departmentId" IS NOT NULL)
    OR ("role" <> 'STAFF' AND "departmentId" IS NULL)
  );

-- 3) Basic sanity checks on data.
ALTER TABLE "User" ADD CONSTRAINT "User_email_lowercase" CHECK ("email" = lower("email"));
ALTER TABLE "Document" ADD CONSTRAINT "Document_size_limit" CHECK ("sizeBytes" > 0 AND "sizeBytes" <= 2097152);
