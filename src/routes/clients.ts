import { Router } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import * as clientsController from '../controllers/clientsController';

const router = Router();

router.use(authenticate);

const CLIENTS_PAGE_ID = 9;

router.get('/next-order-number', authorize(CLIENTS_PAGE_ID, 'read'), clientsController.getNextOrderNumber);
router.get('/', authorize(CLIENTS_PAGE_ID, 'read'), clientsController.getAll);
router.get('/:id', authorize(CLIENTS_PAGE_ID, 'read'), clientsController.getById);
router.post('/', authorize(CLIENTS_PAGE_ID, 'add'), clientsController.create);
router.put('/:id', authorize(CLIENTS_PAGE_ID, 'edit'), clientsController.update);
router.delete('/:id', authorize(CLIENTS_PAGE_ID, 'delete'), clientsController.remove);

export default router;
