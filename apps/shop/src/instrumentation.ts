import { env } from './lib/env';

/** Runs once when the server starts: invalid settings stop the shop at once. */
export function register(): void {
  env();
}
