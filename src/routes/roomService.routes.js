import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { idParam } from '../validators/common.validator.js';
import * as v from '../validators/roomService.validator.js';
import * as c from '../controllers/roomService.controller.js';

/** Mounted at /admin/room-service: the kitchen's order queue and the food & drinks menu. */
const router = Router();

router.get('/orders', authorize('roomservice:read'), validate({ query: v.listOrdersQuery }), c.listOrders);
router.get('/orders/:id', authorize('roomservice:read'), validate({ params: idParam }), c.getOrder);
router.patch('/orders/:id/status', authorize('roomservice:write'), validate({ params: idParam, body: v.statusBody }), c.setStatus);
router.post('/orders/:id/printed', authorize('roomservice:write'), validate({ params: idParam }), c.printed);
router.post('/orders/:id/void', authorize('roomservice:write'), validate({ params: idParam, body: v.voidBody }), c.voidOrder);

router.get('/menu', authorize('roomservice:read'), c.menu);
router.post('/menu/photo', authorize('menu:manage'), validate({ body: v.photoBody }), c.uploadPhoto);
router.post('/menu/import', authorize('menu:manage'), validate({ body: v.importBody }), c.importMenu);
router.post('/menu/categories', authorize('menu:manage'), validate({ body: v.categoryBody }), c.createCategory);
router.patch('/menu/categories/:id', authorize('menu:manage'), validate({ params: idParam, body: v.categoryUpdateBody }), c.updateCategory);
router.delete('/menu/categories/:id', authorize('menu:manage'), validate({ params: idParam }), c.deleteCategory);
router.post('/menu/items', authorize('menu:manage'), validate({ body: v.itemBody }), c.createItem);
router.patch('/menu/items/:id', authorize('menu:manage'), validate({ params: idParam, body: v.itemUpdateBody }), c.updateItem);
router.delete('/menu/items/:id', authorize('menu:manage'), validate({ params: idParam }), c.deleteItem);

export default router;
