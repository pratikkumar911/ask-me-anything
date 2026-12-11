/** An error whose message is safe and useful to show to the end user. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** A document-processing failure whose message is safe to store and show (e.g. "PDF is encrypted"). */
export class UserError extends Error {}
