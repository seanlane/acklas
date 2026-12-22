import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        main: './src/index.ts',
        wrangler: { configPath: './wrangler.toml' },
        // Secrets aren't in wrangler.toml; inject a test token for /publish specs.
        miniflare: {
          bindings: {
            FEED_PUBLISH_TOKEN: 'test-publish-token',
          },
        },
      },
    },
  },
});
