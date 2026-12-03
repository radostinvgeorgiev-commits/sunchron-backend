import { logSafeError } from "../utils/safeLogging.js";

// The last stop for an error that no route answered. Express's own handler
// prints the whole error object, and a broken JSON body carries the raw
// request text with it (a password, a code or a token). Here only the kind
// of error goes to the log, never the request.
export function requestErrorHandler(error, req, res, next) {
  logSafeError("[Request] Failure", error);
  if (res.headersSent) {
    // The answer has already started: cut the connection, as Express does,
    // so the client sees a broken answer and never a short one that looks
    // whole. Express itself would print the error.
    res.destroy();
    return;
  }
  const status =
    Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599
      ? error.status
      : 500;
  // body-parser marks its own errors with a type, such as
  // "entity.parse.failed" or "entity.too.large".
  const bodyError = typeof error?.type === "string" && status < 500;
  res.status(status).json({
    error: bodyError
      ? status === 413
        ? "Заявката е твърде голяма."
        : "Заявката не може да бъде прочетена."
      : "Действието временно не е достъпно. Опитай отново.",
    code: bodyError ? "REQUEST_BODY_INVALID" : "REQUEST_FAILED",
  });
}
