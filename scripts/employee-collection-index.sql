-- Run once per database with an administrative user.
-- Keeps the receive-from-employee row locks limited to that employee's payments.
CREATE INDEX idx_pd_collector
  ON payments_details (pd_collected_emp_user_id, pd_emp_collected, pd_paid);

-- Payments already collected with no usable amount. Any row returned here
-- breaks that employee's list and must be corrected.
SELECT pd_id, pd_collected_emp_user_id, pd_amt, pd_dollar_rate, pd_paid_currency
FROM payments_details
WHERE pd_emp_collected = 1 AND pd_paid = 0
  AND (pd_amt IS NULL OR (pd_paid_currency = 1 AND COALESCE(pd_dollar_rate, 0) = 0));
