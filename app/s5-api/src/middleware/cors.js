import cors from 'cors';

//const allow = (process.env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
const allow = ['http://localhost:4000'];
export default cors({
  origin: (origin, cb) => {
    if (!origin || allow.includes(origin)) return cb(null, true);
    return cb(new Error('Not allowed by CORS'));
  },
  credentials: true,
});
