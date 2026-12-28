import { Router } from 'express';
import authenticate from '../middleware/authenticate';
import { authorize } from '../middleware/authorize';
import * as controller from '../controllers/employeePaymentsController';

const EMP_PAYMENT_PAGE_ID = 29;      // PAYMENT RECEIVED (employee collection)
const RECEIVE_EMP_PAGE_ID = 31;      // RECEIVE FROM EMPLOYEE (admin)

const router = Router();

router.use(authenticate);

router.get('/check',                  authorize(EMP_PAYMENT_PAGE_ID, 'read'),   controller.check);
router.get('/mine',                   authorize(EMP_PAYMENT_PAGE_ID, 'read'),   controller.mine);
router.post('/save',                  authorize(EMP_PAYMENT_PAGE_ID, 'add'),    controller.save);
router.delete('/payments/:paymentId',  authorize(EMP_PAYMENT_PAGE_ID, 'delete'), controller.remove);

router.get('/employees',              authorize(RECEIVE_EMP_PAGE_ID, 'read'),   controller.employees);
router.get('/by-employee/:employeeId', authorize(RECEIVE_EMP_PAGE_ID, 'read'),  controller.byEmployee);
router.post('/receive',               authorize(RECEIVE_EMP_PAGE_ID, 'edit'),   controller.receive);

export default router;
