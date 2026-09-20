import type { Request, Response } from 'express';
import '../types';
import * as receiveReceiptsService from '../services/receiveReceiptsService';

export const checkClient = async (req: Request, res: Response): Promise<void> => {
  try {
    const scheduleId = parseInt(req.query.scheduleId as string, 10);
    const clientId = parseInt(req.query.clientId as string, 10);

    if (isNaN(scheduleId) || isNaN(clientId)) {
      res.status(400).json({ error: 'INVALID_PARAM', message: 'scheduleId and clientId query parameters are required' });
      return;
    }

    const result = await receiveReceiptsService.checkClient(scheduleId, clientId);
    if (!result) {
      res.json({ valid: false });
      return;
    }
    res.json({ valid: true, client: result });
  } catch (error) {
    console.error('Check client error:', error);
    res.status(500).json({ error: 'CHECK_FAILED', message: 'Failed to check client' });
  }
};

export const save = async (req: Request, res: Response): Promise<void> => {
  try {
    const { scheduleId, clientIds, currency } = req.body as {
      scheduleId?: number;
      clientIds?: number[];
      currency?: number;
    };
    const userId = req.user?.userid;

    if (!scheduleId || !clientIds || !Array.isArray(clientIds) || clientIds.length === 0 || !currency) {
      res.status(400).json({ error: 'MISSING_FIELDS', message: 'scheduleId, clientIds and currency are required' });
      return;
    }

    if (!userId) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'User not authenticated' });
      return;
    }

    const result = await receiveReceiptsService.saveReceived(
      Number(scheduleId),
      clientIds.map(Number),
      Number(currency),
      userId
    );

    res.json({ message: `${result.updated} record(s) has been inserted`, updated: result.updated });
  } catch (error) {
    console.error('Save received receipts error:', error);
    res.status(500).json({ error: 'SAVE_FAILED', message: 'Failed to save received receipts' });
  }
};
