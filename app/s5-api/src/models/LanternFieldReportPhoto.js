import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * Photos attached to a field report. Optional: a report can be filed without
 * one. The browser shrinks each photo before upload, so a row is a few hundred
 * KB. Kept in the database rather than on disk because the API container has
 * no data volume; its source tree is baked into the image.
 */
const LanternFieldReportPhoto = sequelize.define(
  'LanternFieldReportPhoto',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    report_id: { type: DataTypes.INTEGER, allowNull: false },
    // report: evidence of the problem. repair: taken when it was closed.
    // review: the site's latest state at a lifecycle review.
    kind: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'report' },
    content_type: { type: DataTypes.STRING(32), allowNull: false },
    byte_size: { type: DataTypes.INTEGER, allowNull: false },
    data: { type: DataTypes.BLOB, allowNull: false },
    uploaded_by_name: { type: DataTypes.STRING(120), allowNull: true },
  },
  {
    tableName: 'lantern_field_report_photos',
    timestamps: true,
    underscored: true,
    indexes: [{ fields: ['report_id'] }],
  },
);

export default LanternFieldReportPhoto;
