/** An error that maps to a documented HTTP status and error code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Extra response headers, for example Retry-After. */
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }

  static invalid(message: string) {
    return new ApiError(400, 'INVALID_REQUEST', message);
  }
  static notFound(code: string, message: string) {
    return new ApiError(404, code, message);
  }
  static conflict(code: string, message: string) {
    return new ApiError(409, code, message);
  }
}
