import prisma from '../prisma';
import { Prisma } from '@prisma/client';
import { getCurrent } from './schedulesService';

export type ReviewFlag = 'EMPTY_OLD' | 'EMPTY_NEW' | 'EQUAL' | 'NEGATIVE' | 'LOW_CONSUMPTION';

export interface EntryRow {
  clientId: number;
  clientName: string;
  zoneId: number | null;
  zoneName: string | null;
  orderNumber: number | null;
  oldAadad: number | null;
  newAadad: number | null;
  approved: boolean;
}

export interface ReviewRow extends EntryRow {
  consumption: number | null;
  flags: ReviewFlag[];
}

interface RawRow {
  csa_client_id: number;
  client_name: string;
  zone_id: number | null;
  zone_name: string | null;
  client_order_num: number | null;
  csa_old: number | null;
  csa_new: number | null;
  csa_approved: number | boolean;
}

const BASE_SELECT = Prisma.sql`
  SELECT csa.csa_client_id, csa.csa_old, csa.csa_new, csa.csa_approved,
         CONCAT_WS(' ', c.client_first_name, c.client_middle_name, c.client_last_name) AS client_name,
         c.client_zone_id AS zone_id, z.zone_name, c.client_order_num
  FROM client_schedule_aadad csa
  JOIN clients c ON c.client_id = csa.csa_client_id
  LEFT JOIN zones z ON z.zone_id = c.client_zone_id
  LEFT JOIN zones_groups zg ON zg.zg_id = z.zone_zg_id
`;

const mapRow = (r: RawRow): EntryRow => ({
  clientId: r.csa_client_id,
  clientName: r.client_name,
  zoneId: r.zone_id,
  zoneName: r.zone_name,
  orderNumber: r.client_order_num,
  oldAadad: r.csa_old,
  newAadad: r.csa_new,
  approved: Boolean(Number(r.csa_approved)),
});

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

// Seeds the current schedule: csa_old = clients.new_addad, csa_new stays empty.
// Idempotent: existing rows (entered or approved) are never overwritten.
export const startSchedule = async (): Promise<{ scheduleId: number; inserted: number }> => {
  const schedule = await getCurrent();
  const inserted = await prisma.$executeRaw(Prisma.sql`
    INSERT INTO client_schedule_aadad (csa_client_id, csa_sch_id, csa_old, csa_new, csa_approved)
    SELECT client_id, ${schedule.id}, new_addad, NULL, 0
    FROM clients
    WHERE client_active = 1 AND client_aadad = 1
    ON DUPLICATE KEY UPDATE csa_client_id = csa_client_id
  `);
  return { scheduleId: schedule.id, inserted };
};

export const getEntries = async (
  zoneId: number | null,
  onlyNotApproved: boolean
): Promise<EntryRow[]> => {
  const schedule = await getCurrent();
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${BASE_SELECT}
    WHERE csa.csa_sch_id = ${schedule.id}
      ${zoneId !== null ? Prisma.sql`AND c.client_zone_id = ${zoneId}` : Prisma.empty}
      ${onlyNotApproved ? Prisma.sql`AND csa.csa_approved = 0` : Prisma.empty}
    ORDER BY zg.zg_desc, z.zone_order, z.zone_id, c.client_order_num, csa.csa_client_id
  `);
  return rows.map(mapRow);
};

export interface EntrySave {
  clientId: number;
  newAadad: number;
}

// Employees can only write csa_new, and only on rows that are not approved yet.
export const saveEntries = async (
  entries: EntrySave[],
  userId: number
): Promise<{ updated: number; skipped: number }> => {
  const schedule = await getCurrent();
  let updated = 0;
  await prisma.$transaction(async (tx) => {
    for (const e of entries) {
      updated += await tx.$executeRaw(Prisma.sql`
        UPDATE client_schedule_aadad
        SET csa_new = ${e.newAadad}, csa_entry_ts = NOW(), csa_user_id = ${userId}
        WHERE csa_client_id = ${e.clientId} AND csa_sch_id = ${schedule.id} AND csa_approved = 0
      `);
    }
  });
  return { updated, skipped: entries.length - updated };
};

export const getReview = async (minDiff: number, zoneGroupId?: number): Promise<ReviewRow[]> => {
  const schedule = await getCurrent();
  const zoneGroupFilter = zoneGroupId === undefined
    ? Prisma.empty
    : Prisma.sql`AND z.zone_zg_id = ${zoneGroupId}`;
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${BASE_SELECT}
    WHERE csa.csa_sch_id = ${schedule.id}
      ${zoneGroupFilter}
    ORDER BY zg.zg_desc, z.zone_order, z.zone_id, c.client_order_num, csa.csa_client_id
  `);
  return rows.map((r) => {
    const base = mapRow(r);
    const { oldAadad: o, newAadad: n } = base;
    const flags: ReviewFlag[] = [];
    if (o === null) flags.push('EMPTY_OLD');
    if (n === null) flags.push('EMPTY_NEW');
    if (o !== null && n !== null) {
      if (n === o) flags.push('EQUAL');
      else if (n < o) flags.push('NEGATIVE');
      else if (n - o < minDiff) flags.push('LOW_CONSUMPTION');
    }
    return { ...base, consumption: o !== null && n !== null ? n - o : null, flags };
  });
};

export interface ReviewValidateRow {
  clientId: number;
  oldAadad: number | null;
  newAadad: number | null;
  checked: boolean;
}

export class ValidationError extends Error {}

// Checked rows: approved and pushed to clients (old/new).
// Unchecked rows: stay unapproved and the client's aadad is left untouched.
export const validateReview = async (
  rows: ReviewValidateRow[],
  userId: number,
  zoneGroupId?: number
): Promise<{ approved: number; skipped: number }> => {
  const schedule = await getCurrent();

  for (const r of rows) {
    if (r.checked && (!isInt(r.oldAadad) || !isInt(r.newAadad))) {
      throw new ValidationError(`Client ${r.clientId}: old and new aadad are required to approve`);
    }
    if (r.oldAadad !== null && !isInt(r.oldAadad)) throw new ValidationError(`Client ${r.clientId}: invalid old aadad`);
    if (r.newAadad !== null && !isInt(r.newAadad)) throw new ValidationError(`Client ${r.clientId}: invalid new aadad`);
  }

  let approved = 0;
  let skipped = 0;
  const zoneGroupFilter = zoneGroupId === undefined
    ? Prisma.empty
    : Prisma.sql`
      AND csa.csa_client_id IN (
        SELECT c.client_id
        FROM clients c
        INNER JOIN zones z ON z.zone_id = c.client_zone_id
        WHERE z.zone_zg_id = ${zoneGroupId}
      )`;
  await prisma.$transaction(async (tx) => {
    for (const r of rows) {
      const found = await tx.$executeRaw(Prisma.sql`
        UPDATE client_schedule_aadad AS csa
        SET csa_old = ${r.oldAadad}, csa_new = ${r.newAadad},
            csa_approved = ${r.checked ? 1 : 0},
            csa_approved_ts = ${r.checked ? Prisma.sql`NOW()` : Prisma.sql`NULL`}
        WHERE csa.csa_client_id = ${r.clientId} AND csa.csa_sch_id = ${schedule.id}
          ${zoneGroupFilter}
      `);
      if (found === 0) continue;

      if (!r.checked) {
        skipped++;
        continue;
      }
      await tx.$executeRaw(Prisma.sql`
        UPDATE clients SET old_addad = ${r.oldAadad}, new_addad = ${r.newAadad}, client_userid = ${userId}
        WHERE client_id = ${r.clientId}
      `);
      approved++;
    }
  });
  return { approved, skipped };
};
