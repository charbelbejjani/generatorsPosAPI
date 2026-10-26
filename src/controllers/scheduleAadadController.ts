import type { Request, Response } from 'express';
import '../types';
import * as svc from '../services/scheduleAadadService';

const handleError = (res: Response, error: unknown, code: string, message: string): void => {
  const err = error as Error;
  if (err.message === 'NO_CURRENT_SCHEDULE' || err.message === 'MULTIPLE_CURRENT_SCHEDULES') {
    res.status(409).json({ error: err.message, message: 'There must be exactly one current schedule' });
    return;
  }
  if (error instanceof svc.ValidationError) {
    res.status(400).json({ error: 'INVALID_DATA', message: err.message });
    return;
  }
  console.error(message, error);
  res.status(500).json({ error: code, message });
};

export const startSchedule = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await svc.startSchedule();
    res.json({ ...result, message: `${result.inserted} client(s) added to the current schedule` });
  } catch (error) {
    handleError(res, error, 'START_FAILED', 'Failed to start the month');
  }
};

export const getEntries = async (req: Request, res: Response): Promise<void> => {
  try {
    const onlyNotApproved = req.query.onlyNotApproved === '1' || req.query.onlyNotApproved === 'true';
    const zoneRaw = req.query.zoneId as string | undefined;
    const zoneId = zoneRaw ? parseInt(zoneRaw, 10) : null;
    if (zoneRaw && isNaN(zoneId as number)) {
      res.status(400).json({ error: 'INVALID_PARAM', message: 'zoneId must be a number' });
      return;
    }
    if (zoneId === null && !onlyNotApproved) {
      res.status(400).json({ error: 'ZONE_REQUIRED', message: 'zoneId is required' });
      return;
    }
    res.json(await svc.getEntries(zoneId, onlyNotApproved));
  } catch (error) {
    handleError(res, error, 'FETCH_FAILED', 'Failed to fetch aadad entries');
  }
};

export const saveEntries = async (req: Request, res: Response): Promise<void> => {
  try {
    const { entries } = req.body as { entries?: svc.EntrySave[] };
    if (!Array.isArray(entries) || entries.length === 0 ||
        entries.some((e) => !Number.isInteger(e.clientId) || !Number.isInteger(e.newAadad) || e.newAadad < 0)) {
      res.status(400).json({ error: 'INVALID_DATA', message: 'entries with clientId and a non-negative integer newAadad are required' });
      return;
    }
    res.json(await svc.saveEntries(entries, req.user!.userid));
  } catch (error) {
    handleError(res, error, 'SAVE_FAILED', 'Failed to save aadad entries');
  }
};

export const getReview = async (req: Request, res: Response): Promise<void> => {
  try {
    const minDiff = Number(req.query.minDiff ?? 0);
    if (isNaN(minDiff)) {
      res.status(400).json({ error: 'INVALID_PARAM', message: 'minDiff must be a number' });
      return;
    }
    const zoneGroupId = parseZoneGroupId(req.query.zoneGroupId as string | undefined);
    if (zoneGroupId === null) {
      res.status(400).json({ error: 'INVALID_PARAM', message: 'zoneGroupId must be a positive whole number' });
      return;
    }
    res.json(await svc.getReview(minDiff, zoneGroupId ?? undefined));
  } catch (error) {
    handleError(res, error, 'FETCH_FAILED', 'Failed to fetch aadad review');
  }
};

export const validateReview = async (req: Request, res: Response): Promise<void> => {
  try {
    const { rows, zoneGroupId: zoneGroupIdRaw } = req.body as {
      rows?: svc.ReviewValidateRow[];
      zoneGroupId?: string | number;
    };
    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ error: 'INVALID_DATA', message: 'rows array is required' });
      return;
    }
    const zoneGroupId = parseZoneGroupId(zoneGroupIdRaw?.toString());
    if (zoneGroupId === null) {
      res.status(400).json({ error: 'INVALID_DATA', message: 'zoneGroupId must be a positive whole number' });
      return;
    }
    res.json(await svc.validateReview(rows, req.user!.userid, zoneGroupId ?? undefined));
  } catch (error) {
    handleError(res, error, 'VALIDATE_FAILED', 'Failed to validate aadad');
  }
};

const parseZoneGroupId = (value: string | undefined): number | null | undefined => {
  if (value === undefined || value === '') return undefined;
  const zoneGroupId = Number(value);
  return Number.isInteger(zoneGroupId) && zoneGroupId > 0 ? zoneGroupId : null;
};
