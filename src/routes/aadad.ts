import { Router } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import * as aadadController from '../controllers/aadadController';
import * as scheduleAadad from '../controllers/scheduleAadadController';

const ADMIN_AADAD_PAGE_ID = 25;      // UPDATE AADAD DATA (admin: start month, legacy endpoints)
const EMP_ENTRY_PAGE_ID = 28;        // UPDATE AADAD (employee entry)
const REVIEW_PAGE_ID = 30;           // AADAD REVIEW (admin validation)

const router = Router();



router.use(authenticate);

// ── schedule-based aadad flow (must be before /:zoneId) ───────────────────────
router.post('/schedule/start',   authorize(ADMIN_AADAD_PAGE_ID, 'edit'), scheduleAadad.startSchedule);
router.get('/entries',           authorize(EMP_ENTRY_PAGE_ID, 'read'),   scheduleAadad.getEntries);
router.put('/entries',           authorize(EMP_ENTRY_PAGE_ID, 'edit'),   scheduleAadad.saveEntries);
router.get('/review',            authorize(REVIEW_PAGE_ID, 'read'),      scheduleAadad.getReview);
router.post('/review/validate',  authorize(REVIEW_PAGE_ID, 'edit'),      scheduleAadad.validateReview);

// ── legacy endpoints (@deprecated: write straight to clients) ─────────────────
router.get('/zone-data',        authorize(ADMIN_AADAD_PAGE_ID, 'read'), aadadController.getZoneData);
router.post('/save',            authorize(ADMIN_AADAD_PAGE_ID, 'edit'), aadadController.saveZoneData);
router.get('/:zoneId/statistics', authorize(ADMIN_AADAD_PAGE_ID, 'read'), aadadController.getStatistics);
router.get('/:zoneId',          authorize(ADMIN_AADAD_PAGE_ID, 'read'), aadadController.getByZone);
router.put('/:zoneId',          authorize(ADMIN_AADAD_PAGE_ID, 'edit'), aadadController.bulkUpdateByZone);

export default router;
