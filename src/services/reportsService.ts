import prisma from '../prisma';
import { Prisma } from '@prisma/client';

// ─── Monthly Schedule Report ──────────────────────────────────────────────────

export interface MonthlyScheduleRow {
  clientId: number;
  clientName: string;
  ampValue: number | null;
  ampNum: number | null;
  pdAmt: number;
  dollarAmt: number;
  paidCurrency: number | null; // 1 = USD, 2 = LBP
  isPaid: boolean;
  zoneId: number | null;
  zoneZgId: number | null;
  zoneName: string | null;
  schedule: string;
}

export interface MonthlyScheduleSummary {
  totalPaidLbp: number;
  totalPaidDollar: number;
  totalUnpaidLbp: number;
  totalUnpaidDollarEquiv: number;
}

export interface MonthlyScheduleResult {
  rows: MonthlyScheduleRow[];
  summary: MonthlyScheduleSummary;
}

export const monthlyScheduleReport = async (
  schId: number,
  zoneGroupId?: number,
): Promise<MonthlyScheduleResult> => {
  const zoneFilter = zoneGroupId !== undefined
    ? Prisma.sql`AND zg.zg_id = ${zoneGroupId}`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<any[]>(Prisma.sql`
    SELECT
      a.amp_num,
      CAST(p.pd_paid AS UNSIGNED) AS is_paid,
      p.pd_paid_currency,
      CONCAT_WS(' ', p.pd_client_first_name, p.pd_client_middle_name, p.pd_client_last_name) AS client_name,
      p.pd_amt,
      p.pd_client_id AS client_id,
      a.amp_value,
      CONCAT_WS(' - ', s.sch_month, s.sch_year) AS schedule_label,
      CEIL(p.pd_amt / NULLIF(p.pd_dollar_rate, 0)) AS dollar_amt,
      z.zone_name,
      z.zone_id,
      z.zone_zg_id
    FROM payments_details p
    INNER JOIN tblschedule s ON s.sch_id = p.pd_sch_id
    INNER JOIN amperage ap ON ap.amp_id = p.pd_client_pay_amp_id
    INNER JOIN amperage a ON a.amp_id = p.pd_client_amp_id
    INNER JOIN zones z ON z.zone_id = p.pd_client_zone_id
    INNER JOIN zones_groups zg ON zg.zg_id = z.zone_zg_id
    WHERE p.pd_active = 1
      AND p.pd_sch_id = ${schId}
      ${zoneFilter}
    ORDER BY zg.zg_desc, z.zone_order, z.zone_id, p.pd_client_order_num, p.pd_client_id, p.pd_id
  `);

  const mapped: MonthlyScheduleRow[] = rows.map(r => ({
    clientId: Number(r.client_id),
    clientName: r.client_name ?? '',
    ampValue: r.amp_value != null ? Number(r.amp_value) : null,
    ampNum: r.amp_num != null ? Number(r.amp_num) : null,
    pdAmt: Number(r.pd_amt ?? 0),
    dollarAmt: Number(r.dollar_amt ?? 0),
    paidCurrency: r.pd_paid_currency != null ? Number(r.pd_paid_currency) : null,
    isPaid: Boolean(Number(r.is_paid ?? 0)),
    zoneId: r.zone_id != null ? Number(r.zone_id) : null,
    zoneZgId: r.zone_zg_id != null ? Number(r.zone_zg_id) : null,
    zoneName: r.zone_name ?? null,
    schedule: r.schedule_label ?? '',
  }));

  const summary: MonthlyScheduleSummary = {
    totalPaidLbp: 0,
    totalPaidDollar: 0,
    totalUnpaidLbp: 0,
    totalUnpaidDollarEquiv: 0,
  };

  for (const row of mapped) {
    if (row.isPaid) {
      if (row.paidCurrency === 1) { // 1 = USD, 2 = LBP
        summary.totalPaidDollar += row.dollarAmt;
      } else {
        summary.totalPaidLbp += row.pdAmt;
      }
    } else {
      summary.totalUnpaidLbp += row.pdAmt;
      summary.totalUnpaidDollarEquiv += row.dollarAmt;
    }
  }

  return { rows: mapped, summary };
};

// ─── Collection (Remaining) Report ───────────────────────────────────────────

export interface CollectionRow {
  clientId: number;
  clientName: string;
  totalAmt: number;
  zoneId: number | null;
  zoneZgId: number | null;
  zoneName: string | null;
}

export interface CollectionResult {
  rows: CollectionRow[];
  totalAmt: number;
}

/**
 * Shows loan or doubtful balances for the selected schedule.
 *
 * @param type  1 = Loans (تحصيل), 2 = Doubtful (ديون هالكة) — stored in pd_paid
 */
export const collectionReport = async (
  schId: number,
  type: number,         // 1 or 2
): Promise<CollectionResult> => {
  const rows = await prisma.$queryRaw<any[]>(Prisma.sql`
    SELECT
      CONCAT_WS(' ', p.pd_client_first_name, p.pd_client_middle_name, p.pd_client_last_name) AS client_name,
      SUM(p.pd_amt) AS allAmt,
      p.pd_client_id AS client_id,
      z.zone_id,
      z.zone_name,
      z.zone_zg_id
    FROM payments_details p
    INNER JOIN clients c ON c.client_id = p.pd_client_id
    INNER JOIN zones z ON z.zone_id = p.pd_client_zone_id
    INNER JOIN zones_groups zg ON zg.zg_id = z.zone_zg_id
    WHERE
      p.pd_active = 1
      AND p.pd_sch_id = ${schId}
      AND p.pd_paid = ${type}
    GROUP BY p.pd_client_id
    HAVING SUM(p.pd_amt) > 0
    ORDER BY zg.zg_desc, z.zone_order, z.zone_id, p.pd_client_order_num, p.pd_client_id
  `);

  const mapped: CollectionRow[] = rows.map(r => ({
    clientId: Number(r.client_id),
    clientName: r.client_name ?? '',
    totalAmt: Number(r.allAmt ?? 0),
    zoneId: r.zone_id != null ? Number(r.zone_id) : null,
    zoneZgId: r.zone_zg_id != null ? Number(r.zone_zg_id) : null,
    zoneName: r.zone_name ?? null,
  }));

  const totalAmt = mapped.reduce((sum, r) => sum + r.totalAmt, 0);
  return { rows: mapped, totalAmt };
};

// ─── Aadad (Meter Readings) Report ───────────────────────────────────────────

export interface AadadRow {
  clientId: number;
  clientName: string;
  ampValue: number | null;
  oldReading: number | null;
  newReading: number | null;
  hasAadad: boolean;
  exceptionFlag: number;
  highlight: boolean; // aadad client with missing or unchanged reading (yellow in PHP)
  zoneId: number | null;
  zoneZgId: number | null;
  zoneName: string | null;
  zoneDesc: string | null;
}

export const aadadReport = async (): Promise<AadadRow[]> => {
  const rows = await prisma.$queryRaw<any[]>(Prisma.sql`
    SELECT
      c.client_id,
      CONCAT_WS(' ', c.client_first_name, c.client_middle_name, c.client_last_name) AS client_name,
      ap.amp_value,
      CAST(c.client_aadad AS UNSIGNED) AS client_aadad,
      c.client_excep_flg,
      IF(c.new_addad = 0 OR c.new_addad IS NULL OR c.new_addad = '', NULL, c.new_addad) AS new_addad,
      IF(c.old_addad = 0 OR c.old_addad IS NULL OR c.old_addad = '', NULL, c.old_addad) AS old_addad,
      z.zone_id,
      z.zone_name,
      z.zone_desc,
      z.zone_zg_id
    FROM clients c
    INNER JOIN amperage ap ON ap.amp_id = c.client_pay_amp_id
    INNER JOIN zones z ON z.zone_id = c.client_zone_id
    INNER JOIN zones_groups zg ON zg.zg_id = z.zone_zg_id
    WHERE c.client_active = 1
    ORDER BY zg.zg_desc, z.zone_order, z.zone_id, c.client_order_num, c.client_id
  `);

  return rows.map(r => {
    const hasAadad = Boolean(Number(r.client_aadad ?? 0));
    const exceptionFlag = Number(r.client_excep_flg ?? 0);
    const newReading = r.new_addad != null ? Number(r.new_addad) : null;
    const oldReading = r.old_addad != null ? Number(r.old_addad) : null;
    // Highlight: aadad client, no exception override, and reading is null or unchanged
    const highlight = hasAadad && exceptionFlag === 0 && (newReading === null || newReading === oldReading);

    return {
      clientId: Number(r.client_id),
      clientName: r.client_name ?? '',
      ampValue: r.amp_value != null ? Number(r.amp_value) : null,
      oldReading,
      newReading,
      hasAadad,
      exceptionFlag,
      highlight,
      zoneId: r.zone_id != null ? Number(r.zone_id) : null,
      zoneZgId: r.zone_zg_id != null ? Number(r.zone_zg_id) : null,
      zoneName: r.zone_name ?? null,
      zoneDesc: r.zone_desc ?? null,
    };
  });
};
