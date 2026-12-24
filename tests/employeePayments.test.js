const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const prisma = require('../dist/prisma').default;
const service = require('../dist/services/employeePaymentsService');

test('my collections include unpaid rows across schedules', async () => {
  const original = prisma.$queryRaw;
  let query;
  prisma.$queryRaw = async sql => {
    query = sql.sql;
    return [
      { pd_id: 1, pd_sch_id: 2, pd_client_id: 3, client_name: 'A', amp_desc: null, amount: 10, currency: 1 },
      { pd_id: 4, pd_sch_id: 5, pd_client_id: 3, client_name: 'A', amp_desc: null, amount: 20, currency: 2 },
    ];
  };
  try {
    const result = await service.getMine(7);
    assert.deepEqual(result.map(r => [r.paymentId, r.scheduleId]), [[1, 2], [4, 5]]);
    assert.match(query, /pd\.pd_paid = 0/);
    assert.doesNotMatch(query, /pd\.pd_sch_id =/);
  } finally { prisma.$queryRaw = original; }
});

test('receipt rejects a changed payment set even when the count matches', async () => {
  const original = prisma.$transaction;
  let writes = 0;
  const version = (id, amount) => createHash('sha256')
    .update(JSON.stringify([id, 1, amount, null])).digest('hex');
  let pending = [{ pd_id: 10, currency: 1, amount: 10 }, { pd_id: 30, currency: 1, amount: 20 }];
  prisma.$transaction = async callback => callback({
    $queryRaw: async statement => Array.isArray(statement) ? [{ userid: 1 }] : pending,
    $executeRaw: async () => { writes++; return 2; },
  });
  try {
    await assert.rejects(service.receiveFromEmployee(1, [
      { paymentId: 10, version: version(10, 10) }, { paymentId: 20, version: version(20, 20) },
    ], 2), { code: 'STALE_LIST' });
    assert.equal(writes, 0);
    await assert.rejects(service.receiveFromEmployee(1, [
      { paymentId: 10, version: version(10, 99) }, { paymentId: 30, version: version(30, 20) },
    ], 2), { code: 'STALE_LIST' });
    assert.deepEqual(await service.receiveFromEmployee(1, [
      { paymentId: 10, version: version(10, 10) }, { paymentId: 30, version: version(30, 20) },
    ], 2), { updated: 2 });
  } finally { prisma.$transaction = original; }
});

test('removal uses the payment ID and requires the original collector and unpaid status', async () => {
  const original = prisma.$transaction;
  let sql;
  prisma.$transaction = async callback => callback({
    $queryRaw: async () => [],
    $executeRaw: async statement => { sql = statement; return 0; },
  });
  try {
    assert.equal(await service.removeCollected(42, 7), false);
    assert.match(sql.sql, /WHERE pd_id =/);
    assert.match(sql.sql, /pd_paid = 0/);
    assert.match(sql.sql, /pd_collected_emp_user_id =/);
    assert.deepEqual(sql.values, [42, 7]);
  } finally { prisma.$transaction = original; }
});
