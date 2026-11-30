CREATE TRIGGER client_reporting_email AFTER INSERT OR UPDATE OR DELETE ON email_accounts FOR EACH ROW EXECUTE FUNCTION client_reporting_invalidate();
