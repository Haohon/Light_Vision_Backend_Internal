export default function errorHandler(err, req, res, next){
  const status = err.status || 500;
  const payload = { error: err.message || 'Internal error' };
  if (process.env.NODE_ENV !== 'production') payload.stack = err.stack;
  res.status(status).json(payload);
}
