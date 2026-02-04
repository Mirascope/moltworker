#!/usr/bin/env bash
set -euo pipefail

# Moltworker Deployment Script
# Usage: ./scripts/deploy.sh [--clean] [--secrets-only]
#
# Required environment variables (or will prompt):
#   ANTHROPIC_API_KEY        - Your Anthropic API key
#   CF_ACCESS_TEAM_DOMAIN    - e.g., "myteam.cloudflareaccess.com"
#   CF_ACCESS_AUD            - Application Audience tag from Access
#
# Optional environment variables:
#   MOLTBOT_GATEWAY_TOKEN    - Auto-generated if not set
#   SLACK_BOT_TOKEN          - Slack bot token (xoxb-...)
#   SLACK_APP_TOKEN          - Slack app token (xapp-...)
#   R2_ACCESS_KEY_ID         - For persistent storage
#   R2_SECRET_ACCESS_KEY     - For persistent storage
#   CF_ACCOUNT_ID            - For R2 storage
#   TELEGRAM_BOT_TOKEN       - Telegram bot token
#   DISCORD_BOT_TOKEN        - Discord bot token
#   CDP_SECRET               - For browser automation
#   WORKER_URL               - Public worker URL for CDP

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

cd "$PROJECT_DIR"

# Load .env file if it exists
load_env_file() {
    local env_file="$1"
    if [[ -f "$env_file" ]]; then
        log_info "Loading secrets from $env_file"
        # Read each line, skip comments and empty lines, export non-empty values
        while IFS='=' read -r key value || [[ -n "$key" ]]; do
            # Skip comments and empty lines
            [[ "$key" =~ ^[[:space:]]*# ]] && continue
            [[ -z "$key" ]] && continue
            # Trim whitespace
            key=$(echo "$key" | xargs)
            value=$(echo "$value" | xargs)
            # Only export if value is non-empty
            if [[ -n "$value" ]]; then
                export "$key"="$value"
            fi
        done < "$env_file"
        return 0
    fi
    return 1
}

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log_info() { echo -e "${GREEN}[INFO]${NC} $1"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }

# Parse arguments
CLEAN_DEPLOY=false
SECRETS_ONLY=false

while [[ $# -gt 0 ]]; do
    case $1 in
        --clean)
            CLEAN_DEPLOY=true
            shift
            ;;
        --secrets-only)
            SECRETS_ONLY=true
            shift
            ;;
        --help|-h)
            echo "Usage: $0 [--clean] [--secrets-only]"
            echo ""
            echo "Options:"
            echo "  --clean        Delete existing worker before deploying (fresh start)"
            echo "  --secrets-only Only update secrets, don't deploy"
            echo ""
            echo "Environment variables can be set before running, or you'll be prompted."
            exit 0
            ;;
        *)
            log_error "Unknown option: $1"
            exit 1
            ;;
    esac
done

# Check for required tools
check_requirements() {
    log_info "Checking requirements..."

    if ! command -v npx &> /dev/null; then
        log_error "npx not found. Please install Node.js"
        exit 1
    fi

    if ! command -v wrangler &> /dev/null && ! npx wrangler --version &> /dev/null; then
        log_error "wrangler not found. Run: npm install"
        exit 1
    fi
}

# Prompt for a secret if not set in environment
prompt_secret() {
    local var_name="$1"
    local description="$2"
    local required="${3:-true}"

    # Check if already set in environment
    if [[ -n "${!var_name:-}" ]]; then
        log_info "$var_name: [already set]"
        return 0
    fi

    if [[ "$required" == "true" ]]; then
        echo -n "Enter $description ($var_name): "
    else
        echo -n "Enter $description ($var_name) [press Enter to skip]: "
    fi

    read -r value

    if [[ -z "$value" ]]; then
        if [[ "$required" == "true" ]]; then
            log_error "$var_name is required"
            exit 1
        fi
        return 1
    fi

    export "$var_name"="$value"
    return 0
}

# Set a wrangler secret from environment variable
set_secret() {
    local var_name="$1"
    local value="${!var_name:-}"

    if [[ -z "$value" ]]; then
        return 1
    fi

    log_info "Setting secret: $var_name"
    echo "$value" | npx wrangler secret put "$var_name" 2>&1 | grep -E "(Success|Error|✨|❌)" || true
}

# Main deployment flow
main() {
    log_info "Moltworker Deployment Script"
    echo ""

    # Load .env file if it exists (before checking requirements so colors work)
    if [[ -f "$SCRIPT_DIR/.env" ]]; then
        load_env_file "$SCRIPT_DIR/.env"
    elif [[ -f "$PROJECT_DIR/.env" ]]; then
        load_env_file "$PROJECT_DIR/.env"
    fi

    check_requirements

    # Install dependencies
    if [[ ! -d "node_modules" ]]; then
        log_info "Installing dependencies..."
        npm install
    fi

    # Clean deploy - delete existing worker first
    if [[ "$CLEAN_DEPLOY" == "true" ]]; then
        log_warn "Clean deploy requested - deleting existing worker..."
        echo ""
        echo "This will delete the worker and all its data (Durable Objects, etc.)"
        echo -n "Are you sure? (y/N): "
        read -r confirm
        if [[ "$confirm" =~ ^[Yy]$ ]]; then
            npx wrangler delete --force 2>/dev/null || log_warn "Worker may not exist yet"
            log_info "Worker deleted. Waiting 5 seconds..."
            sleep 5
        else
            log_info "Skipping delete"
        fi
    fi

    echo ""
    log_info "=== Required Secrets ==="
    echo ""

    # Required: Anthropic API Key
    prompt_secret "ANTHROPIC_API_KEY" "Anthropic API key (sk-ant-...)"

    # Required: Cloudflare Access
    prompt_secret "CF_ACCESS_TEAM_DOMAIN" "CF Access team domain (e.g., myteam.cloudflareaccess.com)"
    prompt_secret "CF_ACCESS_AUD" "CF Access Application Audience tag"

    # Gateway token - use from .env or generate if not provided
    if [[ -z "${MOLTBOT_GATEWAY_TOKEN:-}" ]]; then
        log_info "Generating gateway token (add to scripts/.env to persist)..."
        MOLTBOT_GATEWAY_TOKEN=$(openssl rand -hex 32)
        export MOLTBOT_GATEWAY_TOKEN
        echo ""
        log_warn "Add this to scripts/.env to persist across deploys:"
        echo "MOLTBOT_GATEWAY_TOKEN=$MOLTBOT_GATEWAY_TOKEN"
        echo ""
    else
        log_info "MOLTBOT_GATEWAY_TOKEN: [loaded from .env]"
    fi

    echo ""
    log_info "=== Optional Secrets ==="
    echo "(Press Enter to skip any of these)"
    echo ""

    # Optional: Slack (only prompt if not already set from .env)
    prompt_secret "SLACK_BOT_TOKEN" "Slack bot token (xoxb-...)" false || true
    prompt_secret "SLACK_APP_TOKEN" "Slack app token (xapp-...)" false || true

    # Optional: R2 Storage
    prompt_secret "R2_ACCESS_KEY_ID" "R2 Access Key ID" false || true
    if [[ -n "${R2_ACCESS_KEY_ID:-}" ]]; then
        prompt_secret "R2_SECRET_ACCESS_KEY" "R2 Secret Access Key" false || true
        prompt_secret "CF_ACCOUNT_ID" "Cloudflare Account ID" false || true
    fi

    # Optional: Other chat channels
    prompt_secret "TELEGRAM_BOT_TOKEN" "Telegram bot token" false || true
    prompt_secret "DISCORD_BOT_TOKEN" "Discord bot token" false || true

    # Optional: CDP (browser automation)
    prompt_secret "CDP_SECRET" "CDP shared secret" false || true
    if [[ -n "${CDP_SECRET:-}" ]]; then
        prompt_secret "WORKER_URL" "Worker public URL (e.g., https://moltbot-sandbox.workers.dev)" false || true
    fi

    echo ""
    log_info "=== Setting Secrets ==="
    echo ""

    # Set all secrets that have values
    set_secret "ANTHROPIC_API_KEY"
    set_secret "ANTHROPIC_BASE_URL" || true
    set_secret "CF_ACCESS_TEAM_DOMAIN"
    set_secret "CF_ACCESS_AUD"
    set_secret "MOLTBOT_GATEWAY_TOKEN"

    # Optional secrets
    set_secret "SLACK_BOT_TOKEN" || true
    set_secret "SLACK_APP_TOKEN" || true
    set_secret "R2_ACCESS_KEY_ID" || true
    set_secret "R2_SECRET_ACCESS_KEY" || true
    set_secret "CF_ACCOUNT_ID" || true
    set_secret "TELEGRAM_BOT_TOKEN" || true
    set_secret "DISCORD_BOT_TOKEN" || true
    set_secret "CDP_SECRET" || true
    set_secret "WORKER_URL" || true

    if [[ "$SECRETS_ONLY" == "true" ]]; then
        log_info "Secrets updated (--secrets-only mode)"
        exit 0
    fi

    echo ""
    log_info "=== Deploying Worker ==="
    echo ""

    npm run deploy

    echo ""
    log_info "=== Deployment Complete ==="
    echo ""
    echo "Next steps:"
    echo ""
    echo "1. Access the Control UI:"
    echo "   https://moltbot-sandbox.<your-subdomain>.workers.dev/?token=$MOLTBOT_GATEWAY_TOKEN"
    echo ""
    echo "2. Access the Admin UI (requires CF Access auth):"
    echo "   https://moltbot-sandbox.<your-subdomain>.workers.dev/_admin/"
    echo ""
    echo "3. Monitor logs:"
    echo "   npx wrangler tail"
    echo ""
    log_warn "First request takes 1-2 minutes (container cold start)"
}

main "$@"
