import { Router } from "express";

// Express 4 ignores rejected promises from async handlers, which crashes the process on
// any database error. This router forwards them to the error middleware instead.
export function createRouter() {
  const router = Router();
  for (const method of ["get", "post"]) {
    const original = router[method].bind(router);
    router[method] = (path, ...handlers) =>
      original(path, ...handlers.map((h) => (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)));
  }
  return router;
}
