-- =====================================================================
-- PROD DEPLOY LOG: pages & sections  (Aadad workflow + employee payments)
-- Run this file on PROD at the end of the migration.
-- Idempotent: safe to run more than once.
-- Permissions (users_rights) are intentionally NOT included; handled later.
--
-- RULE: every new page/section added during development must be appended
--       here (and to the tracking table in the HLD doc).
-- =====================================================================

-- ---------------------------------------------------------------------
-- SECTIONS
-- Existing: 1 ADMIN, 2 APPLICATIONS, 3 DATA ENTRY, 4 PARAMETERS, 5 REPORTS
-- New:      6 ACTIONS (the FE "Actions" menu had no section/pages in the DB)
-- ---------------------------------------------------------------------
INSERT INTO section (secid, secname, securl, secorder) VALUES
  (6, 'ACTIONS', '/bejjany_pos/Actions', 6)
ON DUPLICATE KEY UPDATE secname = VALUES(secname), securl = VALUES(securl), secorder = VALUES(secorder);

-- ---------------------------------------------------------------------
-- PAGES   (ids are hard-coded in BE routes + FE PAGE_ID_TO_ROUTE)
-- ---------------------------------------------------------------------
-- Before running on PROD, check ids 28-31 are free:
--   SELECT pageid, pagename FROM pages WHERE pageid >= 28;

INSERT INTO pages (pageid, pagename, section, pageurl, pageactive) VALUES
  (28, 'UPDATE AADAD',          6, '/update_aadad_entry.php',     1),  -- employee aadad entry      -> /actions/update-aadad
  (29, 'PAYMENT RECEIVED',      6, '/payment_received.php',       1),  -- employee collection       -> /actions/payment-received
  (30, 'AADAD REVIEW',          6, '/aadad_review.php',           1),  -- admin review / validate   -> /actions/aadad-review
  (31, 'RECEIVE FROM EMPLOYEE', 6, '/receive_from_employee.php',  1)   -- admin receives from emp   -> /actions/receive-from-employee
ON DUPLICATE KEY UPDATE pagename = VALUES(pagename), section = VALUES(section),
                        pageurl = VALUES(pageurl), pageactive = 1;

-- Verify
SELECT pageid, pagename, pageurl, section FROM pages WHERE pageid BETWEEN 28 AND 31 ORDER BY pageid;
