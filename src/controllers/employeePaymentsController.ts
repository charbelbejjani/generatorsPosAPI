import type { Request, Response } from 'express';
import '../types';
import * as svc from '../services/employeePaymentsService';

const fail = (res: Response, error: unknown, code: string, message: string): void => {
  const err = error as Error;
  if (error instanceof svc.CollectionError) {
    const status = error.code === 'INVALID_CURRENCY' ? 400 : 409;
    res.status(status).json({ error: error.code, message: error.message });
    return;
  }
  if (err.message === 'NO_CURRENT_SCHEDULE' || err.message === 'MULTIPLE_CURRENT_SCHEDULES') {
    res.status(409).json({ error: err.message, message: 'There must be exactly one current schedule' });
    return;
  }
  console.error(message, error);
  res.status(500).json({ error: code, message });
};

export const check = async (req: Request, res: Response): Promise<void> => {
  try {
    const clientId = parseInt(req.query.clientId as string, 10);
    const currency = parseInt(req.query.currency as string, 10);
    if (isNaN(clientId) || (currency !== 1 && currency !== 2)) {
      res.status(400).json({ error: 'INVALID_PARAM', message: 'clientId and currency (1 USD, 2 LBP) are required' });
      return;
    }
    const client = await svc.checkClient(clientId, currency);
    res.json(client ? { valid: true, client } : { valid: false });
  } catch (error) {
    fail(res, error, 'CHECK_FAILED', 'Failed to check client');
  }
};

export const save = async (req: Request, res: Response): Promise<void> => {
  try {
    const { clientIds, currency } = req.body as { clientIds?: number[]; currency?: number };
    if (!Array.isArray(clientIds) || clientIds.length === 0 || clientIds.some((c) => !Number.isInteger(c))) {
      res.status(400).json({ error: 'MISSING_FIELDS', message: 'clientIds and currency are required' });
      return;
    }
    const result = await svc.saveCollected(clientIds, Number(currency), req.user!.userid);
    res.json({ ...result, message: `${result.updated} payment(s) saved` });
  } catch (error) {
    fail(res, error, 'SAVE_FAILED', 'Failed to save payments');
  }
};

export const mine = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await svc.getMine(req.user!.userid));
  } catch (error) {
    fail(res, error, 'FETCH_FAILED', 'Failed to fetch collected payments');
  }
};

export const remove = async (req: Request, res: Response): Promise<void> => {
  try {
    const paymentId = Number(req.params.paymentId);
    if (!Number.isSafeInteger(paymentId) || paymentId <= 0) {
      res.status(400).json({ error: 'INVALID_PARAM', message: 'paymentId must be a positive integer' });
      return;
    }
    const ok = await svc.removeCollected(paymentId, req.user!.userid);
    if (!ok) {
      res.status(409).json({ error: 'NOT_REMOVABLE', message: 'Payment not found, not yours, or already received by admin' });
      return;
    }
    res.json({ success: true });
  } catch (error) {
    fail(res, error, 'DELETE_FAILED', 'Failed to remove payment');
  }
};

export const employees = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await svc.getEmployees());
  } catch (error) {
    fail(res, error, 'FETCH_FAILED', 'Failed to fetch employees');
  }
};

export const byEmployee = async (req: Request, res: Response): Promise<void> => {
  try {
    const employeeId = parseInt(req.params.employeeId, 10);
    if (isNaN(employeeId)) {
      res.status(400).json({ error: 'INVALID_PARAM', message: 'employeeId must be a number' });
      return;
    }
    res.json(await svc.getByEmployee(employeeId));
  } catch (error) {
    fail(res, error, 'FETCH_FAILED', 'Failed to fetch employee payments');
  }
};

export const receive = async (req: Request, res: Response): Promise<void> => {
  try {
    const { employeeId, payments } = req.body as { employeeId?: number; payments?: { paymentId: number; version: string }[] };
    if (!Number.isSafeInteger(employeeId) || !employeeId || employeeId < 1 ||
        !Array.isArray(payments) || payments.length === 0 ||
        payments.some(payment => !payment || !Number.isSafeInteger(payment.paymentId) || payment.paymentId < 1 ||
          typeof payment.version !== 'string' || !/^[a-f0-9]{64}$/.test(payment.version)) ||
        new Set(payments.map(payment => payment.paymentId)).size !== payments.length) {
      res.status(400).json({ error: 'MISSING_FIELDS', message: 'employeeId and unique payment versions are required' });
      return;
    }
    const result = await svc.receiveFromEmployee(employeeId, payments, req.user!.userid);
    res.json({ ...result, message: `${result.updated} payment(s) received` });
  } catch (error) {
    fail(res, error, 'RECEIVE_FAILED', 'Failed to receive payments');
  }
};
