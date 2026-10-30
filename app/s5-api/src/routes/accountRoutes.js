import { Router } from 'express';
import {
  createUser,
  getRoles,
  getSession,
  login,
  logout,
  register,
  listUsers,
  updateProfile,
  updateUser,
} from '../controllers/accountController.js';
import {
  requireAccountPermission,
  resolveAccountSession,
  resolveAccountUser,
} from '../middleware/accountAccess.js';

const router = Router();

router.post('/register', register);
router.post('/login', login);
router.post('/logout', logout);
router.get('/session', resolveAccountSession, getSession);
router.get('/validate', resolveAccountUser, (req, res) => res.status(204).end());
router.use(resolveAccountUser);
router.get('/roles', requireAccountPermission('account.view'), getRoles);
router.patch('/profile', requireAccountPermission('account.edit'), updateProfile);
router.get('/users', requireAccountPermission('users.manage'), listUsers);
router.post('/users', requireAccountPermission('users.manage'), createUser);
router.patch('/users/:id', requireAccountPermission('users.manage'), updateUser);

export default router;
