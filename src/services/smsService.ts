import { createHash, randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import prisma from '../prisma';

export type SmsType = 'normal' | 'reminder' | 'custom';
type Result = 'accepted' | 'failed' | 'unknown' | 'mocked';

export class SmsError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

interface Recipient {
  clientId: number;
  paymentId: number | null;
  mobile: string;
  name: string;
  schedule: string;
  amount: number | null;
  rate: number | null;
}

interface RawRecipient {
  client_id: number;
  payment_id: number | null;
  mobile: string;
  name: string;
  schedule: string;
  amount: number | null;
  rate: number | null;
}

export const isProduction = (): boolean => process.env.APP_ENV === 'production';

const template = (type: Exclude<SmsType, 'custom'>): string => {
  const value = type === 'normal' ? process.env.SMS_TEMPLATE_NORMAL : process.env.SMS_TEMPLATE_REMINDER;
  if (!value) throw new SmsError(503, 'SMS_NOT_CONFIGURED', 'SMS templates are not configured');
  const allowed = new Set(['name', 'schedule', 'amount']);
  const found = [...value.matchAll(/\{([^{}]+)\}/g)].map(match => match[1]);
  if (found.some(key => !allowed.has(key)) || /[{}]/.test(value.replace(/\{[^{}]+\}/g, ''))) {
    throw new SmsError(503, 'INVALID_TEMPLATE', 'SMS template contains invalid placeholders');
  }
  const required = type === 'normal' ? ['name', 'schedule', 'amount'] : ['name'];
  if (required.some(key => !found.includes(key))) {
    throw new SmsError(503, 'INVALID_TEMPLATE', 'SMS template is missing required placeholders');
  }
  return value;
};

const customMessage = (message?: string): string => {
  // The message is hex encoded into the provider URL, so long texts can exceed URL limits.
  if (typeof message !== 'string' || !message.trim() || message.length > 500) {
    throw new SmsError(400, 'INVALID_MESSAGE', 'Enter a custom message of up to 500 characters');
  }
  return message;
};

const render = (type: SmsType, recipient: Recipient, message?: string): string => {
  if (type === 'custom') return customMessage(message);
  const configuredTemplate = template(type);
  if (configuredTemplate.includes('{amount}') && (!recipient.rate || recipient.rate <= 0 || recipient.amount == null)) {
    throw new SmsError(409, 'INVALID_RATE', 'A payment has no valid exchange rate');
  }
  const values: Record<string, string> = {
    name: recipient.name,
    schedule: recipient.schedule,
    amount: recipient.rate && recipient.amount != null
      ? Math.ceil(recipient.amount / recipient.rate).toLocaleString('en-US') : '',
  };
  return configuredTemplate.replace(/\{(name|schedule|amount)\}/g, (_match, key: string) => values[key]);
};

export const getSchedules = async () => prisma.tblschedule.findMany({
  where: { sch_active: true },
  orderBy: { sch_id: 'desc' },
  select: { sch_id: true, sch_month: true, sch_year: true, sch_desc: true },
});

const phoneFilter = (column: Prisma.Sql) => Prisma.sql`
  ${column} IS NOT NULL AND ${column} <> ''
  AND (${column} LIKE '9613%' OR ${column} LIKE '96170%' OR ${column} LIKE '96171%'
    OR ${column} LIKE '96176%' OR ${column} LIKE '96178%' OR ${column} LIKE '96179%'
    OR ${column} LIKE '96181%' OR ${column} LIKE '96103%')
`;

const getRecipients = async (scheduleId: number | null, type: SmsType, clientId?: number): Promise<Recipient[]> => {
  let rows: RawRecipient[];
  if (type === 'custom') {
    const filter = clientId ? Prisma.sql`AND c.client_id = ${clientId}` : Prisma.empty;
    rows = await prisma.$queryRaw<RawRecipient[]>(Prisma.sql`
      SELECT c.client_id, NULL AS payment_id, c.client_mobile AS mobile,
        CONCAT_WS(' ', c.client_title, c.client_first_name, c.client_middle_name, c.client_last_name) AS name,
        '' AS schedule, NULL AS amount, NULL AS rate
      FROM clients c
      WHERE c.client_active = 1 AND ${phoneFilter(Prisma.sql`c.client_mobile`)} ${filter}
      ORDER BY c.client_id
    `);
  } else {
    if (scheduleId === null) throw new SmsError(400, 'INVALID_SCHEDULE', 'Select an active schedule');
    const schedule = await prisma.tblschedule.findFirst({ where: { sch_id: scheduleId, sch_active: true } });
    if (!schedule) throw new SmsError(400, 'INVALID_SCHEDULE', 'Select an active schedule');
    const reminder = type === 'reminder' ? Prisma.sql`AND pd.pd_paid = 0 AND pd.pd_emp_collected = 0` : Prisma.empty;
    const filter = clientId ? Prisma.sql`AND pd.pd_client_id = ${clientId}` : Prisma.empty;
    rows = await prisma.$queryRaw<RawRecipient[]>(Prisma.sql`
      SELECT pd.pd_client_id AS client_id, pd.pd_id AS payment_id, pd.pd_client_mobile AS mobile,
        CONCAT_WS(' ', pd.pd_client_title, pd.pd_client_first_name,
          pd.pd_client_middle_name, pd.pd_client_last_name) AS name,
        CONCAT_WS(' ', s.sch_desc, s.sch_year) AS schedule,
        pd.pd_amt AS amount, pd.pd_dollar_rate AS rate
      FROM payments_details pd
      JOIN tblschedule s ON s.sch_id = pd.pd_sch_id
      JOIN zones z ON z.zone_id = pd.pd_client_zone_id
      JOIN zones_groups zg ON zg.zg_id = z.zone_zg_id
      WHERE pd.pd_sch_id = ${scheduleId} AND pd.pd_active = 1 AND pd.pd_amt > 0
        AND pd.pd_client_id IS NOT NULL AND ${phoneFilter(Prisma.sql`pd.pd_client_mobile`)}
        ${reminder} ${filter}
      ORDER BY pd.pd_id
    `);
  }
  const seen = new Set<number>();
  return rows.map(row => {
    if (seen.has(row.client_id)) {
      throw new SmsError(409, 'DUPLICATE_CLIENT', 'A client has multiple eligible payments in this schedule; resolve this before sending SMS');
    }
    seen.add(row.client_id);
    return {
      clientId: row.client_id, paymentId: row.payment_id, mobile: row.mobile, name: row.name,
      schedule: row.schedule, amount: row.amount, rate: row.rate,
    };
  });
};

const fingerprint = (type: SmsType, recipients: Recipient[], message?: string): string =>
  createHash('sha256').update(JSON.stringify(recipients.map(r =>
    [r.clientId, r.paymentId, r.mobile, render(type, r, message)]))).digest('hex');

const mask = (phone: string): string => phone.length <= 4
  ? '*'.repeat(phone.length)
  : `${'*'.repeat(phone.length - 4)}${phone.slice(-4)}`;

export const preview = async (scheduleId: number | null, type: SmsType, message?: string) => {
  const recipients = await getRecipients(scheduleId, type);
  if (type === 'custom') customMessage(message);
  else template(type);
  return {
    count: recipients.length,
    fingerprint: fingerprint(type, recipients, message),
    sample: recipients.length ? render(type, recipients[0], message) : null,
    recipients: recipients.map(r => ({ clientId: r.clientId, name: r.name, mobile: mask(r.mobile) })),
    mock: !isProduction(),
  };
};

const providerConfig = () => {
  if (process.env.SMS_REAL_ENABLED !== 'true') {
    throw new SmsError(503, 'SMS_NOT_ENABLED', 'Real SMS sending is not enabled');
  }
  const { SMS_PROVIDER_URL, SMS_PROVIDER_USER, SMS_PROVIDER_PASSWORD, SMS_PROVIDER_SENDER } = process.env;
  if (!SMS_PROVIDER_URL || !SMS_PROVIDER_USER || !SMS_PROVIDER_PASSWORD || !SMS_PROVIDER_SENDER) {
    throw new SmsError(503, 'SMS_NOT_CONFIGURED', 'Secure SMS provider configuration is required');
  }
  let url: URL;
  try { url = new URL(SMS_PROVIDER_URL); } catch {
    throw new SmsError(503, 'SMS_NOT_CONFIGURED', 'Invalid SMS provider configuration');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new SmsError(503, 'SMS_NOT_CONFIGURED', 'SMS provider must use a secure HTTPS endpoint');
  }
  return { url, user: SMS_PROVIDER_USER, password: SMS_PROVIDER_PASSWORD, sender: SMS_PROVIDER_SENDER };
};

const sendOne = async (mobile: string, message: string): Promise<Result> => {
  if (!isProduction()) return 'mocked';
  const config = providerConfig();
  const utf16 = Buffer.from(message, 'utf16le').swap16().toString('hex');
  config.url.searchParams.set('user', config.user);
  config.url.searchParams.set('pass', config.password);
  config.url.searchParams.set('sid', config.sender);
  config.url.searchParams.set('mno', mobile);
  config.url.searchParams.set('type', '2');
  config.url.searchParams.set('text', utf16);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(config.url, { signal: controller.signal, redirect: 'error' });
    const body = await response.text();
    // A gateway error or timeout does not prove the message was not sent.
    if (response.status >= 500 || response.status === 408) return 'unknown';
    if (!body.includes('Response')) return 'failed';
    return response.ok ? 'accepted' : 'unknown';
  } catch (error) {
    // Log the name only: the error message can contain the URL with credentials.
    console.error('SMS provider request failed', error instanceof Error ? error.name : 'UnknownError');
    return 'unknown';
  } finally {
    clearTimeout(timeout);
  }
};

export const send = async (
  id: string, userId: number, scheduleId: number | null, type: SmsType,
  expected: string, clientIds: number[], message?: string,
) => {
  const recipients = await getRecipients(scheduleId, type);
  if (type === 'custom') customMessage(message);
  if (fingerprint(type, recipients, message) !== expected) {
    throw new SmsError(409, 'STALE_PREVIEW', 'Recipients or message changed; preview again');
  }
  const selectedIds = new Set(clientIds);
  if (!clientIds.length || selectedIds.size !== clientIds.length) {
    throw new SmsError(400, 'INVALID_RECIPIENTS', 'Select at least one client without duplicates');
  }
  const selected = recipients.filter(r => selectedIds.has(r.clientId));
  if (selected.length !== selectedIds.size) {
    throw new SmsError(409, 'INVALID_RECIPIENTS', 'Some selected clients are no longer eligible; preview again');
  }
  if (isProduction()) providerConfig();
  const items = selected.map(recipient => ({
    id: randomUUID(), recipient, fingerprint: fingerprint(type, [recipient], message),
  }));
  let toSend = items;
  try {
    await prisma.$transaction(async tx => {
      // Locks the SMS page row so two requests cannot both pass the repeat check.
      await tx.$queryRaw`SELECT pageid FROM pages WHERE pageid = 11 FOR UPDATE`;
      const sent = await tx.$queryRaw<{ fingerprint: string }[]>(Prisma.sql`
        SELECT i.fingerprint FROM sms_batch_items i JOIN sms_batches b ON b.id = i.batch_id
        WHERE i.fingerprint IN (${Prisma.join(items.map(item => item.fingerprint))})
          AND i.created_at > NOW() - INTERVAL 24 HOUR
          AND (i.status IN ('accepted', 'unknown', 'dispatching')
            OR (i.status = 'pending' AND b.status = 'processing'))
      `);
      const blocked = new Set(sent.map(row => row.fingerprint));
      toSend = items.filter(item => !blocked.has(item.fingerprint));
      await tx.$executeRaw`
        INSERT INTO sms_batches (id, user_id, schedule_id, sms_type, is_test, is_mock, expected_count, status)
        VALUES (${id}, ${userId}, ${scheduleId ?? 0}, ${type}, ${false}, ${!isProduction()}, ${items.length}, 'processing')
      `;
      const values = items.map(item => Prisma.sql`(
        ${item.id}, ${id}, ${item.recipient.paymentId}, ${mask(item.recipient.mobile)}, ${item.fingerprint},
        ${blocked.has(item.fingerprint) ? 'skipped' : 'pending'}
      )`);
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO sms_batch_items (id, batch_id, payment_id, destination_masked, fingerprint, status)
        VALUES ${Prisma.join(values)}
      `);
    }, { timeout: 30000 });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2002' || (error.code === 'P2010' && String(error.meta?.code) === '1062'))) {
      throw new SmsError(409, 'DUPLICATE_BATCH', 'This send request was already submitted');
    }
    throw error;
  }
  let stopped = false;
  for (const item of toSend) {
    let current: Recipient[] = [];
    try {
      current = await getRecipients(scheduleId, type, item.recipient.clientId);
      if (current[0] && fingerprint(type, current, message) !== item.fingerprint) current = [];
    } catch (error) {
      // A client or schedule that became invalid must not abandon the rest of the batch.
      if (!(error instanceof SmsError)) throw error;
      current = [];
    }
    if (!current[0]) {
      await prisma.$executeRaw`UPDATE sms_batch_items SET status = 'skipped' WHERE id = ${item.id}`;
      continue;
    }
    const claimed = await prisma.$executeRaw`
      UPDATE sms_batch_items SET status = 'dispatching' WHERE id = ${item.id} AND status = 'pending'
    `;
    if (claimed !== 1) throw new SmsError(409, 'ITEM_NOT_READY', 'SMS item is not ready; investigate the batch');
    const result = await sendOne(current[0].mobile, render(type, current[0], message));
    await prisma.$executeRaw`UPDATE sms_batch_items SET status = ${result} WHERE id = ${item.id}`;
    if (result === 'unknown') { stopped = true; break; }
  }
  const status = stopped ? 'stopped' : 'completed';
  await prisma.$executeRaw`UPDATE sms_batches SET status = ${status}, completed_at = NOW() WHERE id = ${id}`;
  return getBatch(id, userId);
};

export const getBatch = async (id: string, userId: number) => {
  const batches = await prisma.$queryRaw<{ id: string; status: string; is_mock: number; is_test: number; expected_count: number }[]>`
    SELECT id, status, is_mock, is_test, expected_count FROM sms_batches WHERE id = ${id} AND user_id = ${userId}
  `;
  if (!batches.length) throw new SmsError(404, 'NOT_FOUND', 'SMS batch not found');
  const items = await prisma.$queryRaw<{ status: string; count: bigint }[]>`
    SELECT status, COUNT(*) AS count FROM sms_batch_items WHERE batch_id = ${id} GROUP BY status
  `;
  return { ...batches[0], items: items.map(item => ({ status: item.status, count: Number(item.count) })) };
};
