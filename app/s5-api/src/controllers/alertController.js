// src/controllers/alertController.js
import Alert from '../models/Alert.js';
import { Op } from 'sequelize';

export async function listAlerts(req, res, next) {
  try {
    const alerts = await Alert.findAll({
      order: [['createdAt', 'DESC']],  // sort by createdAt descending
      limit: 200                        // limit results
    });
    res.json(alerts);
  } catch (e) {
    next(e);
  }
}


/*import Alert from '../models/Alert.js';

export async function listAlerts(req, res, next){
  try{ res.json(await Alert.find().sort({ createdAt: -1 }).limit(200)); }
  catch(e){ next(e); }
}
*/