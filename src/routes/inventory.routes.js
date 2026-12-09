import { Router } from 'express';
import { authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import {
  createCategoryBody,
  listItemsQuery,
  createItemBody,
  updateItemBody,
  itemIdParam,
  recordTransactionBody,
  listTransactionsQuery,
  roomIdParam,
  minibarRestockBody,
} from '../validators/inventory.validator.js';
import * as inventory from '../controllers/inventory.controller.js';

/** Mounted at /admin/inventory */
const router = Router();

router.get('/categories', authorize('inventory:read'), inventory.categories);
router.post('/categories', authorize('inventory:manage'), validate({ body: createCategoryBody }), inventory.createCategory);

router.get('/items', authorize('inventory:read'), validate({ query: listItemsQuery }), inventory.listItems);
router.post('/items', authorize('inventory:manage'), validate({ body: createItemBody }), inventory.createItem);
router.patch('/items/:id', authorize('inventory:manage'), validate({ params: itemIdParam, body: updateItemBody }), inventory.updateItem);

router.get('/transactions', authorize('inventory:read'), validate({ query: listTransactionsQuery }), inventory.listTransactions);
router.post('/transactions', authorize('inventory:stock'), validate({ body: recordTransactionBody }), inventory.recordTransaction);
router.post('/rooms/:roomId/minibar-restock', authorize('inventory:stock'), validate({ params: roomIdParam, body: minibarRestockBody }), inventory.restockMinibar);

export default router;
