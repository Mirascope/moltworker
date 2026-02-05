#!/usr/bin/env bun

/**
 * Moltworker Deployment Script (TypeScript/Bun)
 *
 * Usage: bun scripts/deploy.ts [--clean] [--secrets-only]
 *
 * Loads secrets from scripts/.env or environment variables.
 */

import { $ } from "bun";
import { parseArgs } from "util";
import * as readline from "readline";

// ============================================================
// Types
// ============================================================

/** Secret configuration */
interface SecretConfig {
  name: string;
  description: string;
  required: boolean;
  /** If set, this secret is only required when the dependency secret is present */
  dependsOn?: string;
}

/** Deployment configuration */
interface DeployConfig {
  clean: boolean;
  secretsOnly: boolean;
}

// ============================================================
// Secret Definitions
// ============================================================

const REQUIRED_SECRETS: SecretConfig[] = [
  {
    name: "ANTHROPIC_API_KEY",
    description: "Anthropic API key (sk-ant-...)",
    required: true,
  },
  {
    name: "CF_ACCESS_TEAM_DOMAIN",
    description: "CF Access team domain (e.g., myteam.cloudflareaccess.com)",
    required: true,
  },
  {
    name: "CF_ACCESS_AUD",
    description: "CF Access Application Audience tag",
    required: true,
  },
];

const OPTIONAL_SECRETS: SecretConfig[] = [
  {
    name: "ANTHROPIC_BASE_URL",
    description: "Anthropic base URL (for proxies)",
    required: false,
  },
  {
    name: "SLACK_BOT_TOKEN",
    description: "Slack bot token (xoxb-...)",
    required: false,
  },
  {
    name: "SLACK_APP_TOKEN",
    description: "Slack app token (xapp-...)",
    required: false,
  },
  {
    name: "R2_ACCESS_KEY_ID",
    description: "R2 Access Key ID",
    required: false,
  },
  {
    name: "R2_SECRET_ACCESS_KEY",
    description: "R2 Secret Access Key",
    required: false,
    dependsOn: "R2_ACCESS_KEY_ID",
  },
  {
    name: "CF_ACCOUNT_ID",
    description: "Cloudflare Account ID (for R2)",
    required: false,
    dependsOn: "R2_ACCESS_KEY_ID",
  },
  {
    name: "TELEGRAM_BOT_TOKEN",
    description: "Telegram bot token",
    required: false,
  },
  {
    name: "DISCORD_BOT_TOKEN",
    description: "Discord bot token",
    required: false,
  },
  {
    name: "GEMINI_API_KEY",
    description: "Google Gemini API key",
    required: false,
  },
  {
    name: "CDP_SECRET",
    description: "CDP shared secret",
    required: false,
  },
  {
    name: "WORKER_URL",
    description: "Worker public URL (for CDP)",
    required: false,
    dependsOn: "CDP_SECRET",
  },
];

// ============================================================
// Logging
// ============================================================

const colors = {
  red: "\x1b[0;31m",
  green: "\x1b[0;32m",
  yellow: "\x1b[1;33m",
  reset: "\x1b[0m",
};

function logInfo(msg: string): void {
  console.log(`${colors.green}[INFO]${colors.reset} ${msg}`);
}

function logWarn(msg: string): void {
  console.log(`${colors.yellow}[WARN]${colors.reset} ${msg}`);
}

function logError(msg: string): void {
  console.log(`${colors.red}[ERROR]${colors.reset} ${msg}`);
}

// ============================================================
// Utilities
// ============================================================

/** Load .env file into process.env */
async function loadEnvFile(path: string): Promise<boolean> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    return false;
  }

  logInfo(`Loading secrets from ${path}`);
  const content = await file.text();

  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;

    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();

    if (key && value) {
      process.env[key] = value;
    }
  }

  return true;
}

/** Prompt user for input */
async function prompt(message: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(message, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

/** Prompt for a secret if not already set */
async function promptSecret(config: SecretConfig): Promise<void> {
  const { name, description, required } = config;

  // Check if already set
  if (process.env[name]) {
    logInfo(`${name}: [already set]`);
    return;
  }

  // Check dependency
  if (config.dependsOn && !process.env[config.dependsOn]) {
    return; // Skip if dependency not set
  }

  const suffix = required ? "" : " [press Enter to skip]";
  const value = await prompt(`Enter ${description} (${name})${suffix}: `);

  if (!value) {
    if (required) {
      logError(`${name} is required`);
      process.exit(1);
    }
    return;
  }

  process.env[name] = value;
}

/** Set a wrangler secret from environment */
async function setSecret(name: string): Promise<boolean> {
  const value = process.env[name];
  if (!value) return false;

  logInfo(`Setting secret: ${name}`);

  try {
    const proc = Bun.spawn(["npx", "wrangler", "secret", "put", name], {
      stdin: new Response(value).body,
      stdout: "pipe",
      stderr: "pipe",
    });

    const exitCode = await proc.exited;
    const stdout = await new Response(proc.stdout).text();
    const stderr = await new Response(proc.stderr).text();

    // Print relevant output
    const output = stdout + stderr;
    const relevantLines = output
      .split("\n")
      .filter((line) => /Success|Error|✨|❌/.test(line));
    if (relevantLines.length > 0) {
      console.log(relevantLines.join("\n"));
    }

    return exitCode === 0;
  } catch (error) {
    logError(`Failed to set ${name}: ${error}`);
    return false;
  }
}

/** Generate a random hex token */
function generateToken(bytes: number = 32): string {
  const array = new Uint8Array(bytes);
  crypto.getRandomValues(array);
  return Array.from(array, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Extract worker URL from wrangler deploy output */
function extractWorkerUrl(output: string): string | null {
  // Match patterns like: https://moltbot-sandbox.username.workers.dev
  const match = output.match(/https:\/\/[\w-]+\.[\w-]+\.workers\.dev/);
  return match ? match[0] : null;
}

/** Parse command line arguments */
function parseCliArgs(): DeployConfig {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      clean: { type: "boolean", default: false },
      "secrets-only": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(`
Usage: bun scripts/deploy.ts [options]

Options:
  --clean         Delete existing worker before deploying (fresh start)
  --secrets-only  Only update secrets, don't deploy
  -h, --help      Show this help message

Environment variables can be set in scripts/.env or exported before running.
`);
    process.exit(0);
  }

  return {
    clean: values.clean ?? false,
    secretsOnly: values["secrets-only"] ?? false,
  };
}

// ============================================================
// Main
// ============================================================

async function main(): Promise<void> {
  const config = parseCliArgs();

  logInfo("Moltworker Deployment Script (TypeScript)");
  console.log("");

  // Get project directory (parent of scripts/)
  const scriptDir = import.meta.dir;
  const projectDir = `${scriptDir}/..`;
  process.chdir(projectDir);

  // Load .env file
  const envLoaded =
    (await loadEnvFile(`${scriptDir}/.env`)) ||
    (await loadEnvFile(`${projectDir}/.env`));

  if (!envLoaded) {
    logWarn("No .env file found - will prompt for secrets");
  }

  // Check requirements
  logInfo("Checking requirements...");
  try {
    await $`npx wrangler --version`.quiet();
  } catch {
    logError("wrangler not found. Run: bun install");
    process.exit(1);
  }

  // Install dependencies if needed
  const nodeModules = Bun.file(`${projectDir}/node_modules`);
  if (!(await nodeModules.exists())) {
    logInfo("Installing dependencies...");
    await $`bun install`;
  }

  // Clean deploy
  if (config.clean) {
    logWarn("Clean deploy requested - deleting existing worker...");
    console.log("");
    console.log(
      "This will delete the worker and all its data (Durable Objects, etc.)"
    );
    const confirm = await prompt("Are you sure? (y/N): ");

    if (confirm.toLowerCase() === "y") {
      try {
        await $`npx wrangler delete --force`.quiet();
        logInfo("Worker deleted. Waiting 5 seconds...");
        await Bun.sleep(5000);
      } catch {
        logWarn("Worker may not exist yet");
      }
    } else {
      logInfo("Skipping delete");
    }
  }

  // Collect secrets
  console.log("");
  logInfo("=== Required Secrets ===");
  console.log("");

  for (const secret of REQUIRED_SECRETS) {
    await promptSecret(secret);
  }

  // Handle gateway token
  if (!process.env.MOLTBOT_GATEWAY_TOKEN) {
    logInfo("Generating gateway token (add to scripts/.env to persist)...");
    process.env.MOLTBOT_GATEWAY_TOKEN = generateToken();
    console.log("");
    logWarn("Add this to scripts/.env to persist across deploys:");
    console.log(`MOLTBOT_GATEWAY_TOKEN=${process.env.MOLTBOT_GATEWAY_TOKEN}`);
    console.log("");
  } else {
    logInfo("MOLTBOT_GATEWAY_TOKEN: [loaded from .env]");
  }

  console.log("");
  logInfo("=== Optional Secrets ===");
  console.log("(Press Enter to skip any of these)");
  console.log("");

  for (const secret of OPTIONAL_SECRETS) {
    await promptSecret(secret);
  }

  // Set all secrets
  console.log("");
  logInfo("=== Setting Secrets ===");
  console.log("");

  // Required secrets
  for (const secret of REQUIRED_SECRETS) {
    await setSecret(secret.name);
  }
  await setSecret("MOLTBOT_GATEWAY_TOKEN");

  // Optional secrets
  for (const secret of OPTIONAL_SECRETS) {
    await setSecret(secret.name);
  }

  if (config.secretsOnly) {
    logInfo("Secrets updated (--secrets-only mode)");
    return;
  }

  // Deploy
  console.log("");
  logInfo("=== Deploying Worker ===");
  console.log("");

  let deployOutput = "";
  try {
    const result = await $`bun run deploy`.text();
    deployOutput = result;
    console.log(result);
  } catch (error) {
    logError(`Deployment failed: ${error}`);
    process.exit(1);
  }

  // Extract deployed URL
  const workerUrl = extractWorkerUrl(deployOutput);
  const baseUrl = workerUrl ?? "https://moltbot-sandbox.<your-subdomain>.workers.dev";

  // Success message
  console.log("");
  logInfo("=== Deployment Complete ===");
  console.log("");
  console.log("Next steps:");
  console.log("");
  console.log("1. Access the Control UI:");
  console.log(`   ${baseUrl}/?token=${process.env.MOLTBOT_GATEWAY_TOKEN}`);
  console.log("");
  console.log("2. Access the Admin UI (requires CF Access auth):");
  console.log(`   ${baseUrl}/_admin/`);
  console.log("");
  console.log("3. Monitor logs:");
  console.log("   npx wrangler tail");
  console.log("");
  logWarn("First request takes 1-2 minutes (container cold start)");
}

main().catch((error) => {
  logError(`Unhandled error: ${error}`);
  process.exit(1);
});
