import { Router } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize, authorizeAny } from '../middleware/authorize';
import * as controller from '../controllers/amperagesController';

const AMPERAGE_PAGE_ID = 7;
// also read by Clients (9)
const AMPERAGE_READ_PAGES = [AMPERAGE_PAGE_ID, 9];
const router = Router();

router.get('/', authenticate, authorizeAny(AMPERAGE_READ_PAGES, 'read'), controller.getAll);
router.get('/:id', authenticate, authorizeAny(AMPERAGE_READ_PAGES, 'read'), controller.getById);
router.post('/', authenticate, authorize(AMPERAGE_PAGE_ID, 'add'), controller.create);
router.put('/:id', authenticate, authorize(AMPERAGE_PAGE_ID, 'edit'), controller.update);
router.delete('/:id', authenticate, authorize(AMPERAGE_PAGE_ID, 'delete'), controller.remove);

export default router;
