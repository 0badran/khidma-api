import type { ErrorRequestHandler, Request, Response } from "express";
import { HttpError } from "../lib/errors.js";
import type { ApiErrorEnvelope } from "../lib/response.js";
import { ValidationError } from "../lib/validate.js";

function translate(req: Request, key: string, fallback: string): string {
  return typeof req.t === "function" ? req.t(key) : fallback;
}

function getBodyParserErrorType(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null || !("type" in err)) return undefined;
  return typeof err.type === "string" ? err.type : undefined;
}

function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  fields?: Record<string, string[]>,
): void {
  const body: ApiErrorEnvelope = {
    success: false,
    message,
    error: {
      code,
      message,
      ...(fields ? { fields } : {}),
    },
  };
  res.status(status).json(body);
}

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ValidationError) {
    sendError(res, 400, "VALIDATION_ERROR", translate(req, "errors.validation", "بعض الحقول غير صحيحة."), err.fields);
    return;
  }
  if (err instanceof HttpError) {
    sendError(res, err.status, err.code, translate(req, err.messageKey, err.messageKey));
    return;
  }
  const bodyErrorType = getBodyParserErrorType(err);
  if (err instanceof SyntaxError && bodyErrorType === "entity.parse.failed") {
    sendError(res, 400, "INVALID_JSON", translate(req, "errors.badRequest", "طلب غير صالح."));
    return;
  }
  if (bodyErrorType === "entity.too.large") {
    sendError(res, 413, "PAYLOAD_TOO_LARGE", translate(req, "errors.badRequest", "طلب غير صالح."));
    return;
  }
  console.error(err);
  sendError(res, 500, "INTERNAL_ERROR", translate(req, "errors.internal", "حدث خطأ ما."));
};
