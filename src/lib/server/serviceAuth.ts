/** Internal callers must present the configured bearer credential. */
export function hasServiceAuthorization(request: Request, secret: string | undefined): boolean {
  return Boolean(secret && request.headers.get('Authorization') === `Bearer ${secret}`);
}
