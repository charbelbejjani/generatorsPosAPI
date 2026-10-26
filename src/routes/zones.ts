import { Router } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize, authorizeAny } from '../middleware/authorize';
import * as zonesController from '../controllers/zonesController';

const ZONES_PAGE_ID = 8;
// zones are also read by Clients (9), Update Aadad Data (25) and Update Aadad (28)
const ZONES_READ_PAGES = [ZONES_PAGE_ID, 9, 25, 28];

const router = Router();

router.use(authenticate);

router.get('/', authorizeAny(ZONES_READ_PAGES, 'read'), zonesController.getAll);
router.get('/:id', authorizeAny(ZONES_READ_PAGES, 'read'), zonesController.getById);
router.post('/', authorize(ZONES_PAGE_ID, 'add'), zonesController.create);
router.put('/:id', authorize(ZONES_PAGE_ID, 'edit'), zonesController.update);
router.delete('/:id', authorize(ZONES_PAGE_ID, 'delete'), zonesController.remove);

export default router;
