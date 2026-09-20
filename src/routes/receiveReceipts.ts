import { Router } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import * as controller from '../controllers/receiveReceiptsController';

const RECEIVE_RECEIPTS_PAGE_ID = 13;
const router = Router();

router.use(authenticate);

router.get('/check-client', authorize(RECEIVE_RECEIPTS_PAGE_ID, 'read'), controller.checkClient);
router.post('/save', authorize(RECEIVE_RECEIPTS_PAGE_ID, 'add'), controller.save);

export default router;
