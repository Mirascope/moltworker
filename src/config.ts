/**
 * Configuration constants for Moltbot Sandbox
 */

/** Port that the OpenClaw gateway listens on inside the container */
export const GATEWAY_PORT = 18789;

/** @deprecated Use GATEWAY_PORT instead */
export const MOLTBOT_PORT = GATEWAY_PORT;

/** Maximum time to wait for the gateway to start (3 minutes) */
export const STARTUP_TIMEOUT_MS = 180_000;

/** Mount path for R2 persistent storage inside the container */
export const R2_MOUNT_PATH = '/data/bot';

/**
 * Get the Durable Object instance ID for this bot.
 * Each bot gets its own isolated DO instance (and thus its own container).
 *
 * @param env - Environment bindings
 * @returns Instance ID string (e.g., "bot-abc123" or "default" for single-tenant)
 */
export function getBotInstanceId(env?: { BOT_ID?: string }): string {
  if (env?.BOT_ID) {
    return `bot-${env.BOT_ID}`;
  }
  // Fallback for single-tenant deployments
  return 'default';
}

/**
 * R2 bucket name for persistent storage.
 * In multi-tenant mode, each bot gets its own bucket.
 * Can be overridden via R2_BUCKET_NAME env var.
 */
export function getR2BucketName(env?: { R2_BUCKET_NAME?: string; BOT_ID?: string }): string {
  if (env?.R2_BUCKET_NAME) {
    return env.R2_BUCKET_NAME;
  }
  if (env?.BOT_ID) {
    return `bot-${env.BOT_ID}`;
  }
  // Fallback for single-tenant deployments
  return 'bot-data';
}
