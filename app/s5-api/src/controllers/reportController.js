export async function generateReport(req, res, next) {
  try {
    const { type, from, to } = req.query;
    // TODO: query per type; for now return stub
    res.json({ ok: true, type, from, to, url: null });
  } catch (e) {
    next(e);
  }
}
