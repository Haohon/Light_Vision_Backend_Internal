export default function errorHandler(err, req, res, next) {
  const status = err.status || 500;
  const payload = { error: err.message || 'Internal error' };
  // The stack only where it is asked for: NODE_ENV is unset on staging, and
  // every failing request sent the server's file paths and code to the caller.
  if (process.env.NODE_ENV === 'development') payload.stack = err.stack;
  if (status >= 500)
    console.error('[api] request failed:', req.method, req.originalUrl, err.stack || err.message);
  res.status(status).json(payload);
}
