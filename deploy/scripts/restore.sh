#!/bin/bash
set -e

# Configuration
DEPLOY_DIR=$(dirname "$0")/..
cd "$DEPLOY_DIR"

BACKUP_DIR="./backups"

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

if [ "$1" == "list" ]; then
    echo "Available backups:"
    if ls -1 "${BACKUP_DIR}"/*.sql.gz > /dev/null 2>&1; then
        ls -lh "${BACKUP_DIR}"
    else
        echo "(no backup files found in ${BACKUP_DIR})"
    fi
    exit 0
fi

if [ -z "$1" ]; then
    echo "Usage: $0 <backup_filename> | list"
    exit 1
fi

if [ ! -f .env ]; then
    echo -e "${RED}Error: .env file not found in deploy/.${NC}"
    exit 1
fi

set -a
source .env
set +a

required_vars=(DB_USER DB_PASSWORD DB_NAME)
for var in "${required_vars[@]}"; do
    if [ -z "${!var}" ]; then
        echo -e "${RED}Error: required env var '$var' is missing or empty in .env.${NC}"
        exit 1
    fi
done

BACKUP_FILE="${BACKUP_DIR}/$1"

if [ ! -f "$BACKUP_FILE" ]; then
    echo -e "${RED}Error: Backup file not found: $BACKUP_FILE${NC}"
    exit 1
fi

echo -e "${YELLOW}WARNING: This will overwrite the current database!${NC}"
read -p "Are you sure you want to proceed? (y/N) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "Operation cancelled."
    exit 1
fi

echo -e "\n${YELLOW}1. Stopping application...${NC}"
docker compose stop app

echo -e "\n${YELLOW}2. Restoring database...${NC}"
# Drop and recreate schema (simplified approach: drop public schema)
# Note: In production, might be safer to create a new DB
docker compose exec -T -e PGPASSWORD="$DB_PASSWORD" postgres psql -U "$DB_USER" -d "$DB_NAME" -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"

# Restore
gunzip -c "$BACKUP_FILE" | docker compose exec -T -e PGPASSWORD="$DB_PASSWORD" postgres psql -U "$DB_USER" -d "$DB_NAME"

echo -e "\n${YELLOW}3. Restarting application...${NC}"
docker compose start app

echo -e "\n${GREEN}✅ Restore complete!${NC}"
