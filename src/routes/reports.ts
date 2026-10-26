import { Router } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize, authorizeAny } from '../middleware/authorize';
import * as controller from '../controllers/reportsController';

const MONTHLY_SCHEDULE_REPORT_PAGE_ID = 18;
const COLLECTION_REPORT_PAGE_ID = 23;
const REMAINING_CLIENTS_PAGE_ID = 21; // Remaining Clients page renders the collection report data
const AADAD_REPORT_PAGE_ID = 27;

const router = Router();

router.get('/monthly-schedule', authenticate, authorize(MONTHLY_SCHEDULE_REPORT_PAGE_ID, 'read'), controller.monthlyScheduleReport);
router.get('/collection', authenticate, authorizeAny([COLLECTION_REPORT_PAGE_ID, REMAINING_CLIENTS_PAGE_ID], 'read'), controller.collectionReport);
router.get('/aadad', authenticate, authorize(AADAD_REPORT_PAGE_ID, 'read'), controller.aadadReport);

export default router;
