import type { Response } from "express";

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ApiSuccessEnvelope<T = unknown> {
  success: true;
  message: string;
  data: T;
  meta?: PaginationMeta;
}

export interface ApiErrorEnvelope {
  success: false;
  message: string;
  error: {
    code: string;
    message: string;
    fields?: Record<string, string[]>;
  };
}

interface SuccessOptions {
  status?: number;
  message: string;
  meta?: PaginationMeta;
}

/** Sends a unified success envelope response. */
export function sendSuccess<T>(res: Response, data: T, options: SuccessOptions): void {
  const { status = 200, message, meta } = options;
  const body: ApiSuccessEnvelope<T> = {
    success: true,
    message,
    data,
    ...(meta !== undefined ? { meta } : {}),
  };
  res.status(status).json(body);
}

/** Sends a 201 Created success envelope response. */
export function sendCreated<T>(res: Response, data: T, message: string): void {
  sendSuccess(res, data, { status: 201, message });
}

/** Sends a message-only success envelope response with `data: null`. */
export function sendMessage(res: Response, message: string, status = 200): void {
  sendSuccess(res, null, { status, message });
}

/** Sends a paginated list inside the unified success envelope with `meta`. */
export function sendPaginated<T>(
  res: Response,
  data: T[],
  pagination: { page: number; limit: number; total: number },
  message: string,
): void {
  const { page, limit, total } = pagination;
  sendSuccess(res, data, {
    message,
    meta: {
      page,
      limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    },
  });
}
