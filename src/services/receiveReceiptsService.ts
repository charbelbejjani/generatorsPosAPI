import prisma from '../prisma';
import { Prisma } from '@prisma/client';

export interface ClientCheckResult {
  clientId: number;
  clientName: string;
  amount: number;
}

// matches PHP receive_receips.php randomcheckrec: client must have an
// active, printed, unpaid payment_details row for the given schedule
export const checkClient = async (
  scheduleId: number,
  clientId: number
): Promise<ClientCheckResult | null> => {
  const rows = await prisma.$queryRaw<{ pd_client_id: number; client_name: string; dollar_amt: number | null }[]>(Prisma.sql`
    SELECT
      pd.pd_client_id,
      CONCAT_WS(' ', pd.pd_client_first_name, pd.pd_client_middle_name, pd.pd_client_last_name) AS client_name,
      CEIL(pd.pd_amt / NULLIF(pd.pd_dollar_rate, 0)) AS dollar_amt
    FROM payments_details pd
    WHERE pd.pd_client_id = ${clientId}
      AND pd.pd_sch_id = ${scheduleId}
      AND pd.pd_paid = 0
      AND pd.pd_print = 1
      AND pd.pd_active = 1
      AND pd.pd_emp_collected = 0
    LIMIT 1
  `);

  if (rows.length === 0) return null;
  return { clientId: rows[0].pd_client_id, clientName: rows[0].client_name, amount: Number(rows[0].dollar_amt ?? 0) };
};

export interface SaveResult {
  updated: number;
}

// matches PHP receive_receips.php ranndomsaveelect
export const saveReceived = async (
  scheduleId: number,
  clientIds: number[],
  currency: number,
  userId: number
): Promise<SaveResult> => {
  const updated = await prisma.$executeRaw(Prisma.sql`
    UPDATE payments_details
    SET pd_paid = 1,
        pd_paid_ts = NOW(),
        pd_paid_userid = ${userId},
        pd_paid_currency = ${currency}
    WHERE pd_client_id IN (${Prisma.join(clientIds)})
      AND pd_sch_id = ${scheduleId}
      AND pd_active = 1
      AND pd_print = 1
      AND pd_emp_collected = 0
  `);

  return { updated };
};
