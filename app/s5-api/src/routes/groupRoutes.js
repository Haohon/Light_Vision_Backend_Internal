// src/routes/groupRoutes.js
import express from 'express';
import {
  createGroup,
  getGroups,
  updateGroup,
  deleteGroup,
  addNodeToGroup,
  removeNodeFromGroup
} from '../controllers/groupController.js';

const router = express.Router();


// =====================
// Node management routes
// =====================
// Add a node to a group
//router.patch('/:id/add-node', addNodeToGroup);
router.post('/:id/nodes', addNodeToGroup);

// DELETE a node from a group (specific route MUST come before generic DELETE)
router.delete('/:groupId/nodes/:nodeId', removeNodeFromGroup);


// =====================
// CRUD routes for groups
// =====================
router.post('/', createGroup);          // Create a new group
router.get('/', getGroups);             // Get all groups
router.patch('/:id', updateGroup);      // Update a group by ID
router.delete('/:id', deleteGroup);     // Delete a group by ID

export default router;
