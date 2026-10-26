import { Router } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize, authorizeAny } from '../middleware/authorize';
import * as controller from '../controllers/zoneGroupsController';

const ZONE_GROUPS_PAGE_ID = 6;
// also read by All Action (5), Print Receipts (16) and Monthly Report (18)
const ZONE_GROUPS_READ_PAGES = [ZONE_GROUPS_PAGE_ID, 5, 16, 18, 30];
const router = Router();

router.get('/', authenticate, authorizeAny(ZONE_GROUPS_READ_PAGES, 'read'), controller.getAll);
router.get('/:id', authenticate, authorizeAny(ZONE_GROUPS_READ_PAGES, 'read'), controller.getById);
router.post('/', authenticate, authorize(ZONE_GROUPS_PAGE_ID, 'add'), controller.create);
router.put('/:id', authenticate, authorize(ZONE_GROUPS_PAGE_ID, 'edit'), controller.update);
router.delete('/:id', authenticate, authorize(ZONE_GROUPS_PAGE_ID, 'delete'), controller.remove);

export default router;
