const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../dist/prisma').default;
const sms = require('../dist/services/smsService');

const row = id => ({
  client_id: id, payment_id: id + 100, mobile: `96170${String(id).padStart(6, '0')}`,
  name: `Client ${id}`, schedule: 'Month', amount: 100, rate: 10,
});

const harness = (rows, env = 'staging') => {
  const original = {
    env: { ...process.env }, find: prisma.tblschedule.findFirst, query: prisma.$queryRaw,
    execute: prisma.$executeRaw, transaction: prisma.$transaction, fetch: global.fetch,
  };
  Object.assign(process.env, {
    APP_ENV: env, SMS_REAL_ENABLED: 'true', SMS_TEMPLATE_NORMAL: '{name} {schedule} {amount}',
    SMS_TEMPLATE_REMINDER: 'Reminder {name}', SMS_PROVIDER_URL: 'https://example.invalid/send',
    SMS_PROVIDER_USER: 'test', SMS_PROVIDER_PASSWORD: 'test', SMS_PROVIDER_SENDER: 'test',
  });
  let batches = new Map();
  const items = [];
  const writes = [];
  const queries = [];
  const execute = async (statement, ...args) => {
    const sql = Array.isArray(statement) ? statement.join('?') : statement.sql;
    const values = Array.isArray(statement) ? args : statement.values;
    writes.push({ sql, values });
    if (sql.includes('INSERT INTO sms_batches')) {
      if (batches.has(values[0])) throw new Error('Duplicate batch');
      batches.set(values[0], { id: values[0], user_id: values[1], is_mock: Number(values[5]),
        expected_count: values[6], status: 'processing' });
    } else if (sql.includes('INSERT INTO sms_batch_items')) {
      for (let i = 0; i < values.length; i += 6) {
        items.push({ id: values[i], batch_id: values[i + 1], payment_id: values[i + 2],
          fingerprint: values[i + 4], status: values[i + 5] });
      }
    } else if (sql.includes('UPDATE sms_batch_items')) {
      if (sql.includes("'dispatching'")) items.find(item => item.id === values[0]).status = 'dispatching';
      else if (sql.includes("'skipped'")) items.find(item => item.id === values[0]).status = 'skipped';
      else items.find(item => item.id === values[1]).status = values[0];
    } else if (sql.includes('UPDATE sms_batches')) {
      batches.get(values[1]).status = values[0];
    }
    return 1;
  };
  prisma.tblschedule.findFirst = async () => ({ sch_id: 1 });
  prisma.$executeRaw = execute;
  prisma.$transaction = async callback => callback({ $executeRaw: execute, $queryRaw: prisma.$queryRaw });
  prisma.$queryRaw = async (statement, ...args) => {
    const sql = Array.isArray(statement) ? statement.join('?') : statement.sql;
    const values = Array.isArray(statement) ? args : statement.values;
    queries.push(sql);
    if (sql.includes('FROM pages')) return [{ pageid: 11 }];
    if (sql.includes('SELECT i.fingerprint')) {
      return items.filter(item => values.includes(item.fingerprint) &&
        (['accepted', 'unknown', 'dispatching'].includes(item.status) ||
          (item.status === 'pending' && batches.get(item.batch_id).status === 'processing')));
    }
    if (sql.includes('FROM payments_details pd') || sql.includes('FROM clients c')) {
      const filter = sql.includes('AND pd.pd_client_id = ?') || sql.includes('AND c.client_id = ?');
      return filter ? rows.filter(r => r.client_id === values[values.length - 1]) : rows;
    }
    if (sql.includes('SELECT id, status')) {
      const batch = batches.get(values[0]);
      return batch && batch.user_id === values[1] ? [batch] : [];
    }
    if (sql.includes('GROUP BY status')) {
      const own = items.filter(item => item.batch_id === values[0]);
      return [...new Set(own.map(item => item.status))].map(status => ({
        status, count: BigInt(own.filter(item => item.status === status).length),
      }));
    }
    throw new Error(`Unexpected query: ${sql}`);
  };
  global.fetch = async () => { throw new Error('The real provider must not be called in staging'); };
  return {
    items, writes, queries,
    restore() {
      process.env = original.env;
      prisma.tblschedule.findFirst = original.find;
      prisma.$queryRaw = original.query;
      prisma.$executeRaw = original.execute;
      prisma.$transaction = original.transaction;
      global.fetch = original.fetch;
    },
  };
};

test('one backend request processes all selected clients and mocks staging', async () => {
  const h = harness(Array.from({ length: 15 }, (_, i) => row(i + 1)));
  try {
    const preview = await sms.preview(1, 'reminder');
    assert.equal(preview.recipients.length, 15);
    assert.match(h.queries[0], /pd\.pd_paid = 0 AND pd\.pd_emp_collected = 0/);
    const selected = preview.recipients.slice(1).map(r => r.clientId);
    const result = await sms.send('batch', 1, 1, 'reminder', preview.fingerprint, selected);
    assert.equal(result.status, 'completed');
    assert.equal(result.expected_count, 14);
    assert.deepEqual(result.items, [{ status: 'mocked', count: 14 }]);
    assert.ok(h.items.every(item => item.payment_id !== 101));
    assert.ok(preview.recipients.every(r => r.mobile.startsWith('*')));
  } finally { h.restore(); }
});

test('custom messages use active clients without schedule or persisted text', async () => {
  const h = harness([{ ...row(1), payment_id: null }, { ...row(2), payment_id: null }]);
  const message = 'Maintenance announcement';
  try {
    const preview = await sms.preview(null, 'custom', message);
    assert.match(h.queries[0], /c\.client_active = 1/);
    assert.doesNotMatch(h.queries[0], /payments_details|tblschedule/);
    assert.equal(preview.sample, message);
    await assert.rejects(sms.send('wrong', 1, null, 'custom', preview.fingerprint, [1], 'Changed'), { code: 'STALE_PREVIEW' });
    const result = await sms.send('batch', 1, null, 'custom', preview.fingerprint, [2], message);
    assert.equal(result.expected_count, 1);
    assert.equal(h.items[0].payment_id, null);
    assert.ok(h.writes.every(write => !JSON.stringify(write).includes(message)));
    await assert.rejects(sms.preview(null, 'custom', '   '), { code: 'INVALID_MESSAGE' });
    await assert.rejects(sms.preview(null, 'custom', 'a'.repeat(501)), { code: 'INVALID_MESSAGE' });
  } finally { h.restore(); }
});

test('rejects duplicate clients, invalid selection and stale recipients before creating a batch', async () => {
  const rows = [row(1), row(2)];
  const h = harness(rows);
  try {
    const preview = await sms.preview(1, 'normal');
    await assert.rejects(sms.send('one', 1, 1, 'normal', preview.fingerprint, [1, 1]), { code: 'INVALID_RECIPIENTS' });
    await assert.rejects(sms.send('two', 1, 1, 'normal', preview.fingerprint, [3]), { code: 'INVALID_RECIPIENTS' });
    rows[0].mobile = '96170000099';
    await assert.rejects(sms.send('three', 1, 1, 'normal', preview.fingerprint, [1]), { code: 'STALE_PREVIEW' });
    rows.push({ ...row(1), payment_id: 999 });
    await assert.rejects(sms.preview(1, 'normal'), { code: 'DUPLICATE_CLIENT' });
    assert.equal(h.writes.length, 0);
  } finally { h.restore(); }
});

test('continues on definite failure and stops on uncertain provider outcome', async () => {
  const h = harness([row(1), row(2), row(3), row(4)], 'production');
  let calls = 0;
  global.fetch = async () => {
    calls++;
    if (calls === 3) throw new Error('network timeout');
    return { ok: true, text: async () => calls === 1 ? 'rejected' : 'Response accepted' };
  };
  try {
    const preview = await sms.preview(1, 'reminder');
    const result = await sms.send('batch', 1, 1, 'reminder', preview.fingerprint, [1, 2, 3, 4]);
    assert.equal(result.status, 'stopped');
    assert.equal(calls, 3);
    assert.deepEqual(result.items, [
      { status: 'failed', count: 1 }, { status: 'accepted', count: 1 },
      { status: 'unknown', count: 1 }, { status: 'pending', count: 1 },
    ]);
  } finally { h.restore(); }
});

test('provider configuration prevents insecure production sends', async () => {
  const h = harness([row(1)], 'production');
  try {
    const preview = await sms.preview(1, 'normal');
    delete process.env.SMS_REAL_ENABLED;
    await assert.rejects(sms.send('batch', 1, 1, 'normal', preview.fingerprint, [1]), { code: 'SMS_NOT_ENABLED' });
    process.env.SMS_REAL_ENABLED = 'true';
    process.env.SMS_PROVIDER_URL = 'http://example.invalid/send';
    await assert.rejects(sms.send('batch', 1, 1, 'normal', preview.fingerprint, [1]), { code: 'SMS_NOT_CONFIGURED' });
    assert.equal(h.writes.length, 0);
  } finally { h.restore(); }
});

test('changed clients are skipped while other selected clients continue', async () => {
  const rows = [row(1), row(2)];
  const h = harness(rows, 'production');
  let calls = 0;
  global.fetch = async () => {
    calls++;
    rows[1].mobile = '96170000099';
    return { ok: true, text: async () => 'Response accepted' };
  };
  try {
    const preview = await sms.preview(1, 'normal');
    const result = await sms.send('batch', 1, 1, 'normal', preview.fingerprint, [1, 2]);
    assert.equal(calls, 1);
    assert.deepEqual(result.items, [{ status: 'accepted', count: 1 }, { status: 'skipped', count: 1 }]);
  } finally { h.restore(); }
});

test('an interrupted write leaves the dispatched item unresolved instead of retrying it', async () => {
  const h = harness([row(1), row(2)], 'production');
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return { ok: true, text: async () => 'Response accepted' };
  };
  const execute = prisma.$executeRaw;
  prisma.$executeRaw = async (statement, ...values) => {
    if (values[0] === 'accepted') throw new Error('Database unavailable');
    return execute(statement, ...values);
  };
  try {
    const preview = await sms.preview(1, 'reminder');
    await assert.rejects(sms.send('batch', 1, 1, 'reminder', preview.fingerprint, [1, 2]), /Database unavailable/);
    const result = await sms.getBatch('batch', 1);
    assert.equal(result.status, 'processing');
    assert.equal(calls, 1);
    assert.deepEqual(result.items, [{ status: 'dispatching', count: 1 }, { status: 'pending', count: 1 }]);
  } finally { h.restore(); }
});

test('a gateway error without the marker stops as unknown', async () => {
  const h = harness([row(1), row(2)], 'production');
  global.fetch = async () => ({ ok: false, status: 503, text: async () => 'Service Unavailable' });
  try {
    const preview = await sms.preview(1, 'reminder');
    const result = await sms.send('batch', 1, 1, 'reminder', preview.fingerprint, [1, 2]);
    assert.equal(result.status, 'stopped');
    assert.deepEqual(result.items, [{ status: 'unknown', count: 1 }, { status: 'pending', count: 1 }]);
  } finally { h.restore(); }
});

test('a message already sent is skipped by a new batch', async () => {
  const h = harness([row(1), row(2)], 'production');
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return { ok: true, status: 200, text: async () => calls === 2 ? 'rejected' : 'Response accepted' };
  };
  try {
    const preview = await sms.preview(1, 'reminder');
    await sms.send('first', 1, 1, 'reminder', preview.fingerprint, [1, 2]);
    const result = await sms.send('second', 1, 1, 'reminder', preview.fingerprint, [1, 2]);
    assert.equal(calls, 3);
    assert.deepEqual(result.items, [{ status: 'skipped', count: 1 }, { status: 'accepted', count: 1 }]);
  } finally { h.restore(); }
});

test('a client who becomes ineligible mid-batch does not abandon the batch', async () => {
  const rows = [row(1), row(2), row(3)];
  const h = harness(rows, 'production');
  global.fetch = async () => {
    if (rows.length === 3) rows.push({ ...row(2), payment_id: 999 });
    return { ok: true, status: 200, text: async () => 'Response accepted' };
  };
  try {
    const preview = await sms.preview(1, 'reminder');
    const result = await sms.send('batch', 1, 1, 'reminder', preview.fingerprint, [1, 2, 3]);
    assert.equal(result.status, 'completed');
    assert.deepEqual(result.items, [{ status: 'accepted', count: 2 }, { status: 'skipped', count: 1 }]);
  } finally { h.restore(); }
});

test('a non-success HTTP response containing the marker stops as unknown', async () => {
  const h = harness([row(1), row(2)], 'production');
  global.fetch = async () => ({ ok: false, text: async () => 'Response error' });
  try {
    const preview = await sms.preview(1, 'reminder');
    const result = await sms.send('batch', 1, 1, 'reminder', preview.fingerprint, [1, 2]);
    assert.equal(result.status, 'stopped');
    assert.deepEqual(result.items, [{ status: 'unknown', count: 1 }, { status: 'pending', count: 1 }]);
  } finally { h.restore(); }
});
