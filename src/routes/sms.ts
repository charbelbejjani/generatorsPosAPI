import { Router, Request, Response } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import * as sms from '../services/smsService';

const router = Router();
const PAGE_ID = 11;
router.use(authenticate);

const handle = (action: (req: Request) => Promise<unknown>) => async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await action(req));
  } catch (error) {
    if (error instanceof sms.SmsError) {
      res.status(error.status).json({ error: error.code, message: error.message });
      return;
    }
    console.error('SMS operation failed', error instanceof Error ? error.name : 'UnknownError');
    res.status(500).json({ error: 'SMS_ERROR', message: 'SMS operation failed; check the batch status before retrying' });
  }
};

const params = (input: Record<string, unknown>): { scheduleId: number | null; type: sms.SmsType; message?: string } => {
  if (input.type !== 'normal' && input.type !== 'reminder' && input.type !== 'custom') {
    throw new sms.SmsError(400, 'INVALID_INPUT', 'Select an SMS type');
  }
  if (input.type === 'custom') {
    if (typeof input.message !== 'string') throw new sms.SmsError(400, 'INVALID_MESSAGE', 'Enter a custom message');
    return { scheduleId: null, type: input.type, message: input.message };
  }
  const scheduleId = Number(input.scheduleId);
  if (!Number.isSafeInteger(scheduleId) || scheduleId <= 0) {
    throw new sms.SmsError(400, 'INVALID_INPUT', 'Select a schedule');
  }
  return { scheduleId, type: input.type };
};

const batchId = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-f0-9-]{36}$/i.test(value)) {
    throw new sms.SmsError(400, 'INVALID_BATCH', 'Invalid send request ID');
  }
  return value;
};

router.get('/config', authorize(PAGE_ID, 'read'), handle(async () => ({ mock: !sms.isProduction() })));
router.get('/schedules', authorize(PAGE_ID, 'delete'), handle(async () => sms.getSchedules()));
router.post('/preview', authorize(PAGE_ID, 'delete'), handle(async req => {
  const { scheduleId, type, message } = params(req.body);
  return sms.preview(scheduleId, type, message);
}));
router.get('/batches/:id', authorize(PAGE_ID, 'delete'), handle(async req =>
  sms.getBatch(batchId(req.params.id), req.user!.userid)));
router.post('/send', authorize(PAGE_ID, 'delete'), handle(async req => {
  const { scheduleId, type, message } = params(req.body);
  const id = batchId(req.body.id);
  if (typeof req.body.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(req.body.fingerprint)) {
    throw new sms.SmsError(400, 'INVALID_PREVIEW', 'Preview the recipients before sending');
  }
  if (!Array.isArray(req.body.clientIds) || req.body.clientIds.length === 0 ||
      !req.body.clientIds.every((value: unknown) => Number.isSafeInteger(value) && Number(value) > 0)) {
    throw new sms.SmsError(400, 'INVALID_RECIPIENTS', 'Select at least one valid client');
  }
  return sms.send(id, req.user!.userid, scheduleId, type, req.body.fingerprint, req.body.clientIds, message);
}));

export default router;
