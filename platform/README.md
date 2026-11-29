# Edumentor v2 local API

For the combined UI and API with persistent PostgreSQL, use the [local launcher](local/README.md).

The server loads the hosted lesson shell and its dependencies from the repository's [InsightForge viewer](../insightforge/viewer/).

## Embedded database development

From this directory:

```sh
npm ci
npm run dev:api
```

The dev runner uses `http://127.0.0.1:4176` with development sign-in enabled. It seeds and publishes both synthetic lessons on first start, and keeps the database under `.edumentor-dev.local/pgdata` across restarts. Sign in with `POST /api/dev/sign-in` and a JSON body such as `{"identity":"sam"}`. Sam learns in North, Dana learns in West and teaches in North, Pat publishes in West, and Owner publishes in both.

To restore the original fixtures, stop the server, run `npm run dev:reset`, then start it again. This deletes only the dedicated dev database, including saved progress and local publications. A running server on port 4176 prevents the reset. The `npm start` database is separate, and development sign-in there requires explicit `DEV_AUTH=1`.

For a Vite UI on loopback, use relative `/api` URLs and preserve the browser's Host by setting `changeOrigin: false`. With `changeOrigin: true`, the proxied Host differs from the browser's Origin and session requests carrying that Origin return 404.

```js
server: {
  proxy: {
    '/api': {
      target: 'http://127.0.0.1:4176',
      changeOrigin: false,
    },
  },
}
```

Use `npm test` for the API suite, `npm run spike` for the PGlite RLS proof, and `npm run check:catalog` for the schema check.
