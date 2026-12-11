// Request constraints follow the Zod schemas; response envelopes are intentionally
// generic where different routes return different resource projections.
type Schema = Record<string, unknown>;

const text = (minLength: number, maxLength?: number): Schema => ({
  type: 'string', minLength, ...(maxLength === undefined ? {} : { maxLength }),
});
const integer = (minimum: number, maximum: number): Schema => ({
  type: 'integer', minimum, maximum,
});
const object = (properties: Record<string, Schema>, required: string[]): Schema => ({
  type: 'object', properties, required, additionalProperties: false,
});
const email = { type: 'string', format: 'email' };
const id = { type: 'string', format: 'uuid' };
const productFields = {
  sku: { ...text(2, 64), pattern: '^[a-zA-Z0-9_-]+$' },
  name: text(2, 160),
  description: { type: ['string', 'null'], maxLength: 1000 },
  priceCents: integer(1, 1_000_000),
  stock: integer(0, 1_000_000),
};
const body = (schema: Schema) => ({
  required: true,
  content: { 'application/json': { schema } },
});
const response = (description: string, schema: Schema = { type: 'object' }) => ({
  description, content: { 'application/json': { schema } },
});
const data = response('Resource returned');
const created = response('Resource created or idempotently replayed');
const error = (description: string) => response(description, {
  type: 'object',
  required: ['error'],
  properties: {
    error: { type: 'object', required: ['code', 'message'], properties: {
      code: { type: 'string' }, message: { type: 'string' },
    } },
  },
});
const errors = {
  '400': error('Invalid input'), '401': error('Authentication required or invalid'),
  '403': error('Not authorized'), '404': error('Resource not found'),
  '409': error('Conflict'), '500': error('Internal server error'),
};
const rateLimited = {
  ...error('Too many authentication requests'),
  headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } },
};
const secured = [{ bearerAuth: [] }];
const pathId = { name: 'id', in: 'path', required: true, schema: id };
const pagination = [
  { name: 'page', in: 'query', schema: { ...integer(1, 100_000), default: 1 } },
  { name: 'limit', in: 'query', schema: { ...integer(1, 100), default: 20 } },
];
const operation = (summary: string, options: Record<string, unknown> = {}, status = '200', extraResponses = {}) => ({
  summary, ...options, responses: { [status]: status === '201' ? created : data, ...errors, ...extraResponses },
});

export const openApi = {
  openapi: '3.1.0',
  info: { title: 'OrderFlow API', version: '1.0.0', description: 'Transactional checkout and inventory API.' },
  servers: [{ url: '/' }],
  components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } },
  paths: {
    '/health': { get: operation('Check database availability') },
    '/api/auth/register': { post: operation('Register a customer', {
      requestBody: body(object({ name: text(2, 120), email, password: text(12, 128) }, ['name', 'email', 'password'])),
    }, '201', { '429': rateLimited }) },
    '/api/auth/login': { post: operation('Sign in', {
      requestBody: body(object({ email, password: text(1, 128) }, ['email', 'password'])),
    }, '200', { '429': rateLimited }) },
    '/api/auth/me': { get: operation('Get current account', { security: secured }) },
    '/api/products': {
      get: operation('List active products', { parameters: pagination }),
      post: operation('Create product (admin only)', {
        security: secured, requestBody: body(object(productFields, ['sku', 'name', 'priceCents', 'stock'])),
      }, '201'),
    },
    '/api/products/{id}': {
      get: operation('Get active product', { parameters: [pathId] }),
      patch: operation('Update product (admin only)', {
        security: secured, parameters: [pathId], requestBody: body({
          ...object({ ...productFields, active: { type: 'boolean' } }, []), minProperties: 1,
        }),
      }),
    },
    '/api/orders': {
      get: operation('List accessible orders', { security: secured, parameters: pagination }),
      post: operation('Place or replay order', {
        security: secured,
        parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: {
          ...text(8, 128), pattern: '^[A-Za-z0-9_-]+$',
        } }],
        requestBody: body(object({
          items: { type: 'array', minItems: 1, maxItems: 20, items: object({
            productId: id, quantity: integer(1, 100),
          }, ['productId', 'quantity']), description: 'Each product may appear only once.' },
        }, ['items'])),
      }, '201'),
    },
    '/api/orders/{id}': { get: operation('Get accessible order', { security: secured, parameters: [pathId] }) },
    '/api/orders/{id}/cancel': { post: operation('Cancel order and restore stock', {
      security: secured, parameters: [pathId],
    }) },
  },
};
