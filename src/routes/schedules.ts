import { Router } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize, authorizeAny } from '../middleware/authorize';
import * as controller from '../controllers/schedulesController';

const SCHEDULES_PAGE_ID = 15;
// also read by All Action (5) and Receive Receipts (13)
const SCHEDULES_READ_PAGES = [SCHEDULES_PAGE_ID, 5, 13];
const router = Router();

router.get('/', authenticate, authorizeAny(SCHEDULES_READ_PAGES, 'read'), controller.getAll);
// any authenticated user (employees need the current month); must precede /:id
router.get('/current', authenticate, controller.getCurrent);
router.get('/:id', authenticate, authorizeAny(SCHEDULES_READ_PAGES, 'read'), controller.getById);
router.put('/:id/current', authenticate, authorize(SCHEDULES_PAGE_ID, 'edit'), controller.setCurrent);
router.post('/', authenticate, authorize(SCHEDULES_PAGE_ID, 'add'), controller.create);
router.put('/:id', authenticate, authorize(SCHEDULES_PAGE_ID, 'edit'), controller.update);
router.delete('/:id', authenticate, authorize(SCHEDULES_PAGE_ID, 'delete'), controller.remove);

export default router;
