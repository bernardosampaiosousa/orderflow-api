import { resolve } from 'node:path';
import type { Express } from 'express';

const page = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>OrderFlow API documentation</title>
  <link rel="stylesheet" href="/docs/assets/swagger-ui.css">
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="/docs/assets/swagger-ui-bundle.js"></script>
  <script src="/docs/init.js"></script>
</body>
</html>`;

const initializer = `window.addEventListener('load', () => {
  SwaggerUIBundle({
    url: '/openapi.json',
    dom_id: '#swagger-ui',
    presets: [SwaggerUIBundle.presets.apis],
    layout: 'BaseLayout',
    deepLinking: true,
    persistAuthorization: false,
    validatorUrl: null,
    queryConfigEnabled: false,
  });
});`;

export function mountDocs(app: Express): void {
  const assets = resolve(process.cwd(), '.swagger-ui/node_modules/swagger-ui-dist');
  app.get('/docs', (_req, res) => {
    res.setHeader('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ].join('; '));
    res.type('html').send(page);
  });
  app.get('/docs/init.js', (_req, res) => res.type('application/javascript').send(initializer));
  // Only the required distribution files are accessible, not node_modules.
  for (const name of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
    app.get('/docs/assets/' + name, (_req, res) => {
      res.sendFile(name, { root: assets }, error => {
        if (error && !res.headersSent) {
          res.status(503).json({ error: { code: 'DOCS_ASSETS_MISSING', message: 'Run npm run docs:install' } });
        }
      });
    });
  }
}
