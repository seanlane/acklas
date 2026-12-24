# Acklas repo-wide checks. CI (.github/workflows/ci.yml) runs the matching
# targets for changed paths; `make test` runs everything locally.

.PHONY: test test-api test-worker test-feed test-tiles test-frontend audit-coverage install

test: test-api test-worker test-feed test-tiles test-frontend

# CGO_ENABLED=0 matches how the binary ships (api/AGENTS.md) — test what we deploy.
test-api:
	cd api && CGO_ENABLED=0 go test ./...

# vitest-pool-workers and `wrangler types` need a wrangler.toml; fall back to the example.
test-worker:
	cd claim-worker && ([ -f wrangler.toml ] || cp wrangler.example.toml wrangler.toml)
	cd claim-worker && npm run gen-slur-terms && npm run test -- --run && npm run types

test-feed:
	cd feed-worker && ([ -f wrangler.toml ] || cp wrangler.example.toml wrangler.toml)
	cd feed-worker && npm run test -- --run && npm run types

test-tiles:
	cd tiles-worker && npm test && npx tsc --noEmit

test-frontend:
	cd frontend && npm run test -- --run && npm run build

# Scored-but-unmappable territories. Kept out of `test` because it fetches the live snapshot;
# see frontend/AGENTS.md for the known-unmappable baseline and flags.
audit-coverage:
	cd frontend && node scripts/audit-territory-coverage.mjs

install:
	cd claim-worker && npm install
	cd feed-worker && npm install
	cd tiles-worker && npm install
	cd frontend && npm install

build-api-staging:
	cd api && CGO_ENABLED=0 go build -o api-staging

build-api-prod:
	cd api && CGO_ENABLED=0 go build -o api-prod

# Operator ship to Dallas. Prod needs APP_DEPLOY_CONFIRM=prod.
deploy-api-staging:
	./api/scripts/ops/deploy-api.sh staging

deploy-api-prod:
	APP_DEPLOY_CONFIRM=prod ./api/scripts/ops/deploy-api.sh prod

