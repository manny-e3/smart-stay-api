import { Router } from 'express';
import * as controller from '../controllers/dustbin.controller.js';

const router = Router();

router.get('/', controller.getDustbins);
router.post('/', controller.postRegisterDustbin);
router.patch('/:id', controller.patchDustbin);
router.post('/:id/emptied', controller.postMarkEmptied);
router.delete('/:id', controller.deleteDustbin);

export default router;

