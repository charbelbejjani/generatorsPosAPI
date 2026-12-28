import prisma from '../prisma';
import { Prisma } from '@prisma/client';
import { getCurrent } from './schedulesService';
import { createHash } from 'crypto';

export const CURRENCY_USD = 1;
export const CURRENCY_LBP = 2;

export class CollectionError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export interface CollectionRow {
  paymentId: number;
  scheduleId: number | null;
  clientId: number;
  clientName: string;
  amperage: string | null;
  amount: number;
  currency: number | null;
  collectedTs?: Date | null;
  version: string;
}

interface RawRow {
  pd_id: number;
  pd_sch_id: number | null;
  pd_client_id: number;
  client_name: string;
  amp_desc: string | null;
  amount: number | null;
  currency: number | null;
  collected_ts?: Date | null;
}

const collectionVersion = (r: Pick<RawRow, 'pd_id' | 'currency' | 'amount' | 'collected_ts'>): string =>
  createHash('sha256').update(JSON.stringify([
    r.pd_id, r.currency, r.amount == null ? null : Number(r.amount), r.collected_ts?.toISOString() ?? null,
  ])).digest('hex');

const mapRow = (r: RawRow): CollectionRow => {
  if (r.amount == null) throw new CollectionError('INVALID_AMOUNT', 'A payment has no valid amount or exchange rate');
  return {
    paymentId: r.pd_id,
    scheduleId: r.pd_sch_id,
    clientId: r.pd_client_id,
    clientName: r.client_name,
    amperage: r.amp_desc,
    amount: Number(r.amount),
    currency: r.currency,
    collectedTs: r.collected_ts,
    version: collectionVersion(r),
  };
};

// pd_amt is stored in LBP; USD is derived with the schedule's dollar rate.
const amountFor = (currency: Prisma.Sql) => Prisma.sql`
  CASE WHEN ${currency} = ${CURRENCY_USD}
       THEN CEIL(pd.pd_amt / NULLIF(pd.pd_dollar_rate, 0))
       ELSE pd.pd_amt END`;

const SELECT_COLS = Prisma.sql`
  pd.pd_id, pd.pd_sch_id,
  pd.pd_client_id,
  CONCAT_WS(' ', pd.pd_client_first_name, pd.pd_client_middle_name, pd.pd_client_last_name) AS client_name,
  a.amp_desc`;

const validCurrency = (c: number): boolean => c === CURRENCY_USD || c === CURRENCY_LBP;

// ── Employee ─────────────────────────────────────────────────────────────────

export const checkClient = async (clientId: number, currency: number): Promise<CollectionRow | null> => {
  const schedule = await getCurrent();
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT ${SELECT_COLS}, ${amountFor(Prisma.sql`${currency}`)} AS amount, ${currency} AS currency
    FROM payments_details pd
    LEFT JOIN amperage a ON a.amp_id = pd.pd_client_pay_amp_id
    WHERE pd.pd_client_id = ${clientId}
      AND pd.pd_sch_id = ${schedule.id}
      AND pd.pd_paid = 0
      AND pd.pd_print = 1
      AND pd.pd_active = 1
      AND pd.pd_emp_collected = 0
    LIMIT 1
  `);
  return rows.length ? mapRow(rows[0]) : null;
};

export const saveCollected = async (
  clientIds: number[],
  currency: number,
  userId: number
): Promise<{ updated: number }> => {
  if (!validCurrency(currency)) throw new CollectionError('INVALID_CURRENCY', 'Invalid currency');
  const ids = [...new Set(clientIds)];
  const schedule = await getCurrent();

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT userid FROM users WHERE userid = ${userId} FOR UPDATE`;
    const updated = await tx.$executeRaw(Prisma.sql`
      UPDATE payments_details
      SET pd_emp_collected = 1,
          pd_collected_emp_user_id = ${userId},
          pd_collected_emp_ts = NOW(),
          pd_paid_currency = ${currency}
      WHERE pd_client_id IN (${Prisma.join(ids)})
        AND pd_sch_id = ${schedule.id}
        AND pd_paid = 0 AND pd_print = 1 AND pd_active = 1 AND pd_emp_collected = 0
        AND pd_amt IS NOT NULL
        AND (${currency} <> ${CURRENCY_USD} OR pd_dollar_rate > 0)
    `);
    if (updated !== ids.length) {
      throw new CollectionError('MISMATCH', 'Some payments are no longer available; reload and retry');
    }
    return { updated };
  });
};

export const getMine = async (userId: number): Promise<CollectionRow[]> => {
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT ${SELECT_COLS}, ${amountFor(Prisma.sql`pd.pd_paid_currency`)} AS amount,
           pd.pd_paid_currency AS currency, pd.pd_collected_emp_ts AS collected_ts
    FROM payments_details pd
    LEFT JOIN amperage a ON a.amp_id = pd.pd_client_pay_amp_id
    WHERE pd.pd_emp_collected = 1 AND pd.pd_paid = 0
      AND pd.pd_collected_emp_user_id = ${userId}
    ORDER BY pd.pd_collected_emp_ts DESC
  `);
  return rows.map(mapRow);
};

// Only the collector can remove, and only while the admin has not received it.
export const removeCollected = async (paymentId: number, userId: number): Promise<boolean> => {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT userid FROM users WHERE userid = ${userId} FOR UPDATE`;
    const updated = await tx.$executeRaw(Prisma.sql`
      UPDATE payments_details
      SET pd_emp_collected = 0, pd_collected_emp_user_id = NULL,
          pd_collected_emp_ts = NULL, pd_paid_currency = NULL
      WHERE pd_id = ${paymentId}
        AND pd_emp_collected = 1 AND pd_paid = 0
        AND pd_collected_emp_user_id = ${userId}
    `);
    return updated === 1;
  });
};

// ── Admin ────────────────────────────────────────────────────────────────────

export const getEmployees = async (): Promise<{ userId: number; name: string; count: number }[]> => {
  const rows = await prisma.$queryRaw<{ userid: number; name: string; cnt: bigint }[]>(Prisma.sql`
    SELECT u.userid, CONCAT_WS(' ', u.first_name, u.last_name) AS name, COUNT(*) AS cnt
    FROM payments_details pd
    JOIN users u ON u.userid = pd.pd_collected_emp_user_id
    WHERE pd.pd_emp_collected = 1 AND pd.pd_paid = 0
    GROUP BY u.userid, name
    ORDER BY name
  `);
  return rows.map((r) => ({ userId: r.userid, name: r.name, count: Number(r.cnt) }));
};

export interface EmployeeCollections {
  rows: CollectionRow[];
  totals: { currency: number; count: number; amount: number }[];
}

export const getByEmployee = async (employeeId: number): Promise<EmployeeCollections> => {
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT ${SELECT_COLS}, ${amountFor(Prisma.sql`pd.pd_paid_currency`)} AS amount,
           pd.pd_paid_currency AS currency, pd.pd_collected_emp_ts AS collected_ts
    FROM payments_details pd
    LEFT JOIN amperage a ON a.amp_id = pd.pd_client_pay_amp_id
    WHERE pd.pd_emp_collected = 1 AND pd.pd_paid = 0
      AND pd.pd_collected_emp_user_id = ${employeeId}
    ORDER BY pd.pd_collected_emp_ts DESC
  `);
  const mapped = rows.map(mapRow);
  const totals = new Map<number, { currency: number; count: number; amount: number }>();
  for (const r of mapped) {
    const key = r.currency ?? 0;
    const t = totals.get(key) ?? { currency: key, count: 0, amount: 0 };
    t.count++;
    t.amount += r.amount;
    totals.set(key, t);
  }
  return { rows: mapped, totals: [...totals.values()] };
};

export const receiveFromEmployee = async (
  employeeId: number,
  payments: { paymentId: number; version: string }[],
  adminId: number
): Promise<{ updated: number }> => {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT userid FROM users WHERE userid = ${employeeId} FOR UPDATE`;
    const pending = await tx.$queryRaw<Pick<RawRow, 'pd_id' | 'currency' | 'amount' | 'collected_ts'>[]>(Prisma.sql`
      SELECT pd.pd_id, pd.pd_paid_currency AS currency,
        ${amountFor(Prisma.sql`pd.pd_paid_currency`)} AS amount,
        pd.pd_collected_emp_ts AS collected_ts
      FROM payments_details pd
      WHERE pd.pd_emp_collected = 1 AND pd.pd_paid = 0
        AND pd.pd_collected_emp_user_id = ${employeeId}
      FOR UPDATE
    `);
    const expected = new Map(payments.map(payment => [payment.paymentId, payment.version]));
    if (pending.length !== expected.size || pending.some(row => expected.get(row.pd_id) !== collectionVersion(row))) {
      throw new CollectionError('STALE_LIST', 'The list changed; reload and try again');
    }
    const updated = await tx.$executeRaw(Prisma.sql`
      UPDATE payments_details
      SET pd_paid = 1, pd_paid_ts = NOW(), pd_paid_userid = ${adminId}
      WHERE pd_emp_collected = 1 AND pd_paid = 0
        AND pd_collected_emp_user_id = ${employeeId}
    `);
    if (updated !== expected.size) {
      throw new CollectionError('STALE_LIST', 'The list changed; reload and try again');
    }
    return { updated };
  });
};
