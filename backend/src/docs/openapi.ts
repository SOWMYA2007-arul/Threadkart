/**
 * OpenAPI 3.1 contract for the ThreadKart API (Phases 1–6).
 * Served at /api/v1/openapi.json and rendered at /api/docs (non-production).
 * Each phase extends this document alongside its routes.
 */
import { z } from 'zod';
import { productInputSchema } from '@threadkart/shared';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object) => ({ 'application/json': { schema } });
const errorResponses = (...codes: number[]) =>
  Object.fromEntries(codes.map((c) => [String(c), { description: errDesc[c] ?? 'Error', content: json(ref('Error')) }]));
const errDesc: Record<number, string> = {
  400: 'Validation error',
  401: 'Not authenticated / session ended',
  403: 'Forbidden, suspended, or CSRF check failed',
  404: 'Not found',
  409: 'Conflict (duplicate, or not allowed in the current state)',
  413: 'File too large',
  503: 'AI service unavailable (code AI_UNAVAILABLE): fall back to text search',
  415: 'Unsupported file type (checked by content, not extension)',
  429: 'Rate limited',
};
const csrfHeader = {
  name: 'X-CSRF-Token',
  in: 'header',
  required: true,
  description: 'Must equal the value of the tk_csrf cookie (double-submit CSRF protection).',
  schema: { type: 'string' },
};

export const openapi = {
  openapi: '3.1.0',
  info: {
    title: 'ThreadKart Marketplace API',
    version: '1.0.0-phase9',
    description:
      'Access tokens are short-lived JWTs sent as `Authorization: Bearer`. Refresh tokens live in an httpOnly ' +
      '`tk_rt` cookie scoped to /api/v1/auth and rotate on every use.',
  },
  servers: [{ url: '/api/v1' }],
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      ProductInput: z.toJSONSchema(productInputSchema, { io: 'input', unrepresentable: 'any' }),
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: { type: 'string', example: 'VALIDATION_ERROR' },
              message: { type: 'string' },
              details: {
                type: 'array',
                items: { type: 'object', properties: { path: { type: 'string' }, message: { type: 'string' } } },
              },
              requestId: { type: 'string' },
            },
          },
        },
      },
      AuthUser: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          email: { type: 'string', format: 'email' },
          fullName: { type: 'string' },
          phone: { type: ['string', 'null'] },
          role: { type: 'string', enum: ['CUSTOMER', 'SELLER', 'ADMIN'] },
          emailVerified: { type: 'boolean' },
          createdAt: { type: 'string', format: 'date-time' },
          seller: {
            type: ['object', 'null'],
            properties: {
              id: { type: 'string', format: 'uuid' },
              businessName: { type: 'string' },
              status: { type: 'string', enum: ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'] },
            },
          },
        },
      },
      AuthResponse: {
        type: 'object',
        properties: { accessToken: { type: 'string' }, expiresIn: { type: 'integer', example: 900 }, user: ref('AuthUser') },
      },
      Message: { type: 'object', properties: { message: { type: 'string' } } },
      RegisterCustomer: {
        type: 'object',
        required: ['fullName', 'email', 'password'],
        properties: {
          fullName: { type: 'string', minLength: 2, maxLength: 120 },
          email: { type: 'string', format: 'email' },
          password: { type: 'string', minLength: 10, maxLength: 128, description: 'At least one letter and one digit' },
          phone: { type: 'string', example: '9876543210' },
        },
      },
      RegisterSeller: {
        allOf: [
          ref('RegisterCustomer'),
          {
            type: 'object',
            required: ['businessName', 'sellerType'],
            properties: {
              businessName: { type: 'string' },
              sellerType: { type: 'string', enum: ['MANUFACTURER', 'WHOLESALER', 'RETAILER', 'WEAVER', 'TRADER'] },
              gstin: { type: 'string', example: '24ABCDE1234F1Z5' },
            },
          },
        ],
      },
    },
  },
  paths: {
    '/health': { get: { tags: ['System'], summary: 'Liveness + database check', responses: { 200: { description: 'OK' }, 503: { description: 'Database unreachable' } } } },
    '/auth/register': {
      post: {
        tags: ['Auth'], summary: 'Register a customer account',
        requestBody: { required: true, content: json(ref('RegisterCustomer')) },
        responses: { 201: { description: 'Created; sets tk_rt and tk_csrf cookies', content: json(ref('AuthResponse')) }, ...errorResponses(400, 409, 429) },
      },
    },
    '/auth/register/seller': {
      post: {
        tags: ['Auth'], summary: 'Register a seller account (status PENDING until admin approval)',
        requestBody: { required: true, content: json(ref('RegisterSeller')) },
        responses: { 201: { description: 'Created', content: json(ref('AuthResponse')) }, ...errorResponses(400, 409, 429) },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Auth'], summary: 'Sign in',
        requestBody: { required: true, content: json({ type: 'object', required: ['email', 'password'], properties: { email: { type: 'string' }, password: { type: 'string' } } }) },
        responses: { 200: { description: 'Signed in', content: json(ref('AuthResponse')) }, ...errorResponses(400, 401, 403, 429) },
      },
    },
    '/auth/refresh': {
      post: {
        tags: ['Auth'], summary: 'Rotate refresh token and get a new access token', parameters: [csrfHeader],
        responses: { 200: { description: 'New tokens', content: json(ref('AuthResponse')) }, ...errorResponses(401, 403) },
      },
    },
    '/auth/logout': {
      post: { tags: ['Auth'], summary: 'Revoke the current session', parameters: [csrfHeader], responses: { 204: { description: 'Signed out' }, ...errorResponses(403) } },
    },
    '/auth/forgot-password': {
      post: {
        tags: ['Auth'], summary: 'Request a password reset email (always 202)',
        requestBody: { required: true, content: json({ type: 'object', required: ['email'], properties: { email: { type: 'string' } } }) },
        responses: { 202: { description: 'Accepted', content: json(ref('Message')) }, ...errorResponses(400, 429) },
      },
    },
    '/auth/reset-password': {
      post: {
        tags: ['Auth'], summary: 'Set a new password with a reset token; signs out all devices',
        requestBody: { required: true, content: json({ type: 'object', required: ['token', 'password'], properties: { token: { type: 'string' }, password: { type: 'string' } } }) },
        responses: { 200: { description: 'Password updated', content: json(ref('Message')) }, ...errorResponses(400, 429) },
      },
    },
    '/auth/verify-email': {
      post: {
        tags: ['Auth'], summary: 'Confirm email address',
        requestBody: { required: true, content: json({ type: 'object', required: ['token'], properties: { token: { type: 'string' } } }) },
        responses: { 200: { description: 'Verified', content: json(ref('Message')) }, ...errorResponses(400) },
      },
    },
    '/auth/verify-email/resend': {
      post: { tags: ['Auth'], summary: 'Resend verification email', security: [{ bearer: [] }], responses: { 202: { description: 'Sent' }, ...errorResponses(401, 429) } },
    },
    '/categories': { get: { tags: ['Catalogue'], summary: 'Category tree with active product counts', responses: { 200: { description: 'OK' } } } },
    '/products': {
      get: {
        tags: ['Catalogue'],
        summary: 'Search, filter, sort and paginate products (with facets)',
        description: 'Text search tries exact words (with textile synonyms), then typo-tolerant matching, then any word; `matchMode` says which. Keyword searches on page 1 are logged anonymously (HMAC actor hash) and return `searchEventId`.',
        parameters: [
          ['q', 'Search text'], ['category', 'Category slug (includes sub-categories)'], ['material', 'Comma list: COTTON,SILK,LINEN,POLYESTER,VISCOSE,WOOL'],
          ['pattern', 'Comma list of patterns'], ['colour', 'Comma list of colour families'], ['seller', 'Comma list of seller slugs'],
          ['priceMin', 'From-price lower bound (INR)'], ['priceMax', 'From-price upper bound (INR)'], ['widthMin', 'inches'], ['widthMax', 'inches'],
          ['gsmMin', 'GSM'], ['gsmMax', 'GSM'], ['moqMax', 'Maximum minimum-order quantity'], ['inStock', 'true to hide out-of-stock'],
          ['channel', 'retail | wholesale'], ['sort', 'relevance | popular | newest | price_asc | price_desc'], ['page', '1-based'], ['pageSize', '1-48 (default 24)'],
        ].map(([name, description]) => ({ name, in: 'query', required: false, description, schema: { type: 'string' } })),
        responses: { 200: { description: 'Paged product cards, facets, matchMode, searchEventId' }, ...errorResponses(400, 404) },
      },
    },
    '/products/{id}': { get: { tags: ['Catalogue'], summary: 'Product detail: variants, stock, tiers, fibres, images, seller', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/products/compare': { get: { tags: ['Catalogue'], summary: 'Side-by-side detail for up to 4 products', parameters: [{ name: 'ids', in: 'query', required: true, description: 'Comma-separated product ids', schema: { type: 'string' } }], responses: { 200: { description: 'OK' }, ...errorResponses(400) } } },
    '/discover': { get: { tags: ['Discovery'], summary: 'Non-personalised rails: new arrivals, trending, in-season collections, category spotlight', parameters: [{ name: 'exclude', in: 'query', required: false, description: 'Top-level category slugs to skip in the spotlight', schema: { type: 'string' } }], responses: { 200: { description: 'OK' } } } },
    '/collections/{slug}': { get: { tags: ['Discovery'], summary: 'Products in an active collection', parameters: [{ name: 'slug', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/events/product': { post: { tags: ['Analytics'], summary: 'Record an anonymous product view / compare-add (for Demand Intelligence)', requestBody: { required: true, content: json({ type: 'object', required: ['productId', 'type'], properties: { productId: { type: 'string', format: 'uuid' }, variantId: { type: 'string', format: 'uuid' }, type: { type: 'string', enum: ['VIEW', 'COMPARE_ADD'] }, source: { type: 'string' }, searchEventId: { type: 'integer' } } }) }, responses: { 202: { description: 'Recorded' }, ...errorResponses(400, 404, 429) } } },
    '/users/me/addresses': { get: { tags: ['Addresses'], summary: 'List saved addresses', security: [{ bearer: [] }], responses: { 200: { description: 'OK' } } }, post: { tags: ['Addresses'], summary: 'Add an address (max 10; first becomes default)', security: [{ bearer: [] }], responses: { 201: { description: 'Created' }, ...errorResponses(400, 409) } } },
    '/users/me/addresses/{id}': { put: { tags: ['Addresses'], summary: 'Update an address', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404) } }, delete: { tags: ['Addresses'], summary: 'Delete an address', security: [{ bearer: [] }], responses: { 204: { description: 'Deleted' }, ...errorResponses(404) } } },
    '/wishlist': { get: { tags: ['Wishlist'], summary: 'Saved products', security: [{ bearer: [] }], responses: { 200: { description: 'OK' } } } },
    '/wishlist/items': { post: { tags: ['Wishlist'], summary: 'Save a product (idempotent). Optional attribution { source, searchEventId } (accepted only for a search by this user or this browser).', security: [{ bearer: [] }], responses: { 201: { description: 'Saved' }, ...errorResponses(404) } } },
    '/cart': { get: { tags: ['Cart'], summary: 'Priced cart with per-line issues, per-seller shipping and optional ?coupon=', security: [{ bearer: [] }], responses: { 200: { description: 'CartView' } } } },
    '/cart/items': { post: { tags: ['Cart'], summary: 'Add a variant (quantity respects MOQ and step) or a swatch (swatch: true, quantity 1). Optional attribution { source, searchEventId } links the add (and a later purchase) to the search that led here; accepted only for a search by this user or this browser.', security: [{ bearer: [] }], responses: { 201: { description: 'CartView' }, ...errorResponses(400, 404, 409) } } },
    '/cart/items/{id}': { patch: { tags: ['Cart'], summary: 'Change quantity', security: [{ bearer: [] }], responses: { 200: { description: 'CartView' }, ...errorResponses(400, 404) } }, delete: { tags: ['Cart'], summary: 'Remove a line', security: [{ bearer: [] }], responses: { 200: { description: 'CartView' } } } },
    '/checkout': { post: { tags: ['Orders'], summary: 'Create a PENDING order, reserve stock and open a gateway order (idempotent by idempotencyKey)', security: [{ bearer: [] }], responses: { 201: { description: 'CheckoutResponse with payment session' }, ...errorResponses(400, 403, 409, 429) } } },
    '/orders': { get: { tags: ['Orders'], summary: 'Your orders (paged)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' } } } },
    '/orders/{id}': { get: { tags: ['Orders'], summary: 'Order detail: seller shipments, timeline, items, payment, refunds, returns', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/orders/{id}/payment': { get: { tags: ['Orders'], summary: 'Re-open payment for a PENDING order within its reservation window', security: [{ bearer: [] }], responses: { 200: { description: 'PaymentSession' }, ...errorResponses(404, 409) } } },
    '/orders/{id}/cancel': { post: { tags: ['Orders'], summary: 'Cancel (whole order or one seller part) before dispatch; paid parts are restocked and refunded', security: [{ bearer: [] }], responses: { 200: { description: 'Updated order' }, ...errorResponses(400, 404, 409) } } },
    '/orders/{id}/returns': { post: { tags: ['Orders'], summary: 'Request a return within 7 days of delivery', security: [{ bearer: [] }], responses: { 201: { description: 'Updated order' }, ...errorResponses(400, 404, 409) } } },
    '/payments/verify': { post: { tags: ['Payments'], summary: 'Verify the Checkout signature HMAC(order_id|payment_id) and confirm a CAPTURED payment', security: [{ bearer: [] }], responses: { 200: { description: 'CONFIRMED | ALREADY_CONFIRMED | AWAITING_CAPTURE | LATE_PAYMENT_REFUNDED' }, ...errorResponses(400, 404) } } },
    '/payments/failed': { post: { tags: ['Payments'], summary: 'Record a failed attempt (order stays payable until expiry)', security: [{ bearer: [] }], responses: { 200: { description: 'Recorded' } } } },
    '/payments/webhook': { post: { tags: ['Payments'], summary: 'Razorpay webhook: X-Razorpay-Signature = HMAC(raw body, webhook secret); deduplicated by X-Razorpay-Event-Id', responses: { 200: { description: 'ok | duplicate' }, 400: { description: 'Invalid signature or payload' } } } },
    '/products/{id}/reviews': { get: { tags: ['Reviews'], summary: 'Approved reviews with average and distribution', responses: { 200: { description: 'OK' } } }, post: { tags: ['Reviews'], summary: 'Verified-purchase review (after delivery, once per product)', security: [{ bearer: [] }], responses: { 201: { description: 'APPROVED or PENDING moderation' }, ...errorResponses(400, 403) } } },
    '/notifications': { get: { tags: ['Notifications'], summary: 'Latest notifications and unread count', security: [{ bearer: [] }], responses: { 200: { description: 'OK' } } } },
    '/notifications/read': { post: { tags: ['Notifications'], summary: 'Mark given ids (or all) as read', security: [{ bearer: [] }], responses: { 204: { description: 'Done' } } } },
    '/users/me': {
      get: { tags: ['Users'], summary: 'Current user', security: [{ bearer: [] }], responses: { 200: { description: 'OK', content: json({ type: 'object', properties: { user: ref('AuthUser') } }) }, ...errorResponses(401) } },
      patch: {
        tags: ['Users'], summary: 'Update name / phone', security: [{ bearer: [] }],
        requestBody: { required: true, content: json({ type: 'object', properties: { fullName: { type: 'string' }, phone: { type: 'string' } } }) },
        responses: { 200: { description: 'Updated' }, ...errorResponses(400, 401) },
      },
    },
    '/users/me/password': {
      post: {
        tags: ['Users'], summary: 'Change password (signs out other devices)', security: [{ bearer: [] }],
        requestBody: { required: true, content: json({ type: 'object', required: ['currentPassword', 'newPassword'], properties: { currentPassword: { type: 'string' }, newPassword: { type: 'string' } } }) },
        responses: { 200: { description: 'Changed' }, ...errorResponses(400, 401) },
      },
    },
    '/seller/me': { get: { tags: ['Seller'], summary: 'Own seller profile, documents and approval status', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } }, patch: { tags: ['Seller'], summary: 'Update GSTIN, description and display location', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 403, 409) } } },
    '/seller/me/documents': { post: { tags: ['Seller'], summary: 'Upload a private verification document (PDF/JPG/PNG ≤ 5 MB, magic-byte checked)', security: [{ bearer: [] }], requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, documentType: { type: 'string', enum: ['GST_CERTIFICATE', 'UDYAM', 'PAN', 'BANK_PROOF', 'TRADE_LICENCE', 'OTHER'] } } } } } }, responses: { 201: { description: 'Uploaded' }, ...errorResponses(400, 403, 409, 413, 415) } } },
    '/seller/me/documents/{id}': { delete: { tags: ['Seller'], summary: 'Remove a document that is still PENDING', security: [{ bearer: [] }], responses: { 204: { description: 'Deleted' }, ...errorResponses(404) } } },
    '/seller/products': { get: { tags: ['Seller'], summary: 'Own listings with status counts (?status, ?q)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } }, post: { tags: ['Seller'], summary: 'Create a DRAFT listing with variants, tiers, fibres and opening stock', security: [{ bearer: [] }], requestBody: { required: true, content: json({ $ref: '#/components/schemas/ProductInput' }) }, responses: { 201: { description: 'Created' }, ...errorResponses(400, 403) } } },
    '/seller/products/{id}': { get: { tags: ['Seller'], summary: 'Editable listing (own only; others → 404)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } }, put: { tags: ['Seller'], summary: 'Update a listing; removed variants are deactivated, never deleted', security: [{ bearer: [] }], requestBody: { required: true, content: json({ $ref: '#/components/schemas/ProductInput' }) }, responses: { 200: { description: 'OK' }, ...errorResponses(400, 404, 409) } } },
    '/seller/products/{id}/submit': { post: { tags: ['Seller'], summary: 'Submit for admin review (approved seller, ≥1 photo)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(403, 404, 409) } } },
    '/seller/products/{id}/archive': { post: { tags: ['Seller'], summary: 'Hide a listing from buyers', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/seller/products/{id}/restore': { post: { tags: ['Seller'], summary: 'Restore an archived listing as DRAFT', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404, 409) } } },
    '/seller/products/{id}/images': { post: { tags: ['Seller'], summary: 'Upload a photo (JPEG/PNG/WebP ≥300 px, ≤5 MB; EXIF/GPS stripped; max 8)', security: [{ bearer: [] }], requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, variantId: { type: 'string', format: 'uuid' }, alt: { type: 'string' } } } } } }, responses: { 201: { description: 'Updated listing' }, ...errorResponses(400, 404, 409, 413, 415) } } },
    '/seller/products/{id}/images/{imageId}': { patch: { tags: ['Seller'], summary: 'Set cover photo, linked colour or alt text', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404) } }, delete: { tags: ['Seller'], summary: 'Delete a photo', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/seller/inventory': { get: { tags: ['Seller'], summary: 'Stock per variant (?low=true, ?q)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/seller/inventory/{variantId}/adjust': { post: { tags: ['Seller'], summary: 'Restock or correct stock via the ledger; cannot go below reserved', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404, 409) } } },
    '/seller/inventory/{variantId}/movements': { get: { tags: ['Seller'], summary: 'Last 50 stock movements', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/seller/orders': { get: { tags: ['Seller'], summary: 'Own seller orders (paged, ?status)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/seller/orders/{id}': { get: { tags: ['Seller'], summary: 'Seller order detail with allowed next actions', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/seller/orders/{id}/status': { post: { tags: ['Seller'], summary: 'CONFIRMED→PROCESSING→SHIPPED (carrier + tracking required)→DELIVERED; buyer notified', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404, 409) } } },
    '/seller/returns/{id}': { post: { tags: ['Seller'], summary: 'APPROVE / REJECT (note required) / RECEIVE (restock + proportional refund)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404, 409) } } },
    '/seller/analytics': { get: { tags: ['Seller'], summary: 'Revenue, orders, units, refunds, daily series, top products (?days=7|30|90|365)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/overview': { get: { tags: ['Admin'], summary: 'Counts, moderation queues, 30-day GMV and daily series', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/sellers': { get: { tags: ['Admin'], summary: 'Sellers (paged, ?status, ?q)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/sellers/{id}': { get: { tags: ['Admin'], summary: 'Seller detail with documents and listing counts', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/admin/sellers/{id}/documents/{docId}': { get: { tags: ['Admin'], summary: 'Stream a private document, or ?link=1 for a 5-minute signed URL (Cloudinary). Audited.', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/admin/sellers/{id}/decision': { post: { tags: ['Admin'], summary: 'APPROVE / REJECT / SUSPEND / REINSTATE (reason required for REJECT and SUSPEND). Audited.', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404, 409) } } },
    '/admin/users': { get: { tags: ['Admin'], summary: 'Users (paged, ?role, ?status, ?q)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/users/{id}/action': { post: { tags: ['Admin'], summary: 'SUSPEND (revokes all sessions) / REACTIVATE. Not for admins or yourself. Audited.', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 403, 404, 409) } } },
    '/admin/products': { get: { tags: ['Admin'], summary: 'Moderation queue (?status, default PENDING_REVIEW)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/products/{id}': { get: { tags: ['Admin'], summary: 'Listing as submitted', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/admin/products/{id}/decision': { post: { tags: ['Admin'], summary: 'APPROVE (publish) / REJECT / TAKEDOWN with reason. Audited.', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404, 409) } } },
    '/admin/reviews': { get: { tags: ['Admin'], summary: 'Reviews by status (default PENDING)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/reviews/{id}/decision': { post: { tags: ['Admin'], summary: 'APPROVE / REJECT a held review; recomputes the rating. Audited.', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404, 409) } } },
    '/admin/orders': { get: { tags: ['Admin'], summary: 'All orders (paged, ?status, ?q)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/orders/{id}': { get: { tags: ['Admin'], summary: 'Order detail with customer contact', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } } },
    '/admin/categories': { get: { tags: ['Admin'], summary: 'All categories incl. hidden', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } }, post: { tags: ['Admin'], summary: 'Create a category (max two levels). Audited.', security: [{ bearer: [] }], responses: { 201: { description: 'Created' }, ...errorResponses(400, 409) } } },
    '/admin/categories/{slug}': { put: { tags: ['Admin'], summary: 'Update a category. Audited.', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404, 409) } } },
    '/admin/disputes': { get: { tags: ['Admin'], summary: 'Disputes (paged, ?status)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/disputes/{id}': { patch: { tags: ['Admin'], summary: 'Move to IN_REVIEW / RESOLVED / CLOSED (resolution required to close); customer notified. Audited.', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 404, 409) } } },
    '/admin/audit': { get: { tags: ['Admin'], summary: 'Audit log (paged, ?action prefix, ?entityType)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/ai/image-search': { post: { tags: ['AI'], summary: 'Photo search: multipart `file` (JPEG/PNG/WebP ≤5 MB, ≥64 px) + optional `category`, `maxPrice`, `inStock`. Returns ranked ACTIVE products, detected colours and model info. The photo is not stored. 12/min per IP.', requestBody: { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, category: { type: 'string' }, maxPrice: { type: 'number' }, inStock: { type: 'string', enum: ['true', 'false'] } } } } } }, responses: { 200: { description: 'ImageSearchResponse' }, ...errorResponses(400, 413, 415, 429, 503) } } },
    '/ai/image-search/status': { get: { tags: ['AI'], summary: 'Whether photo search is available and whether it runs in degraded (non-CLIP) mode', responses: { 200: { description: '{ available, model?, degraded?, indexedImages? }' } } } },
    '/assistant/chat': { post: { tags: ['AI'], summary: 'Fabric assistant turn. Body: { message (≤500), history (≤8 turns), previous (filters from the last reply), previousPrices }. Returns reply text with [P#]/[K#] refs, product cards from the DB, sources, follow-ups, understood filters, relaxed filters and a /search URL. 20 per 10 min per user/IP.', requestBody: { required: true, content: json({ type: 'object', required: ['message'], properties: { message: { type: 'string', maxLength: 500 }, history: { type: 'array', maxItems: 8 }, previous: { type: 'object', nullable: true }, previousPrices: { type: 'array', items: { type: 'number' } } } }) }, responses: { 200: { description: 'AssistantReply' }, ...errorResponses(400, 429, 503) } } },
    '/assistant/status': { get: { tags: ['AI'], summary: 'Whether the assistant is available and whether replies are AI-written or basic', responses: { 200: { description: '{ available, mode?, semantic? }' } } } },
    '/products/{id}/matches': { get: { tags: ['AI'], summary: 'Product matching: "Pairs well with" (complementary fabrics) and "More like this" (similar alternatives), each with up to 3 reasons generated from the scoring components. Optional ?colour=%23RRGGBB scores harmony against the selected variant. In-stock only, max 2 per seller. Never fails: { available:false } when the AI service is down.', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }, { name: 'colour', in: 'query', schema: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$' } }], responses: { 200: { description: 'ProductMatches { available, similar[], complements[], anchorColour? }' }, ...errorResponses(400) } } },
    '/admin/matching/queue': { get: { tags: ['Admin'], summary: 'Next unlabelled match pairs for quality review (?task=complements|similar)', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/matching/labels': { post: { tags: ['Admin'], summary: 'Label a suggested pair GOOD / POOR (upsert). Audited as MATCH_LABEL.', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(400, 401, 403) } } },
    '/admin/matching/stats': { get: { tags: ['Admin'], summary: 'Label counts and share of GOOD per task', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(401, 403) } } },
    '/admin/demand/overview': { get: { tags: ['Admin'], summary: 'Demand intelligence KPIs for the last N complete weeks vs the N before: people searching, unmet and zero-result rates, search to view/cart/purchase conversion, by search type. Aggregates only; anything from fewer than DEMAND_MIN_USERS people is null.', security: [{ bearer: [] }], parameters: [{ name: 'weeks', in: 'query', schema: { type: 'integer', enum: [4, 8, 12], default: 4 } }, { name: 'scope', in: 'query', schema: { type: 'string', enum: ['REAL', 'ALL'], default: 'REAL' }, description: 'ALL also counts the flagged simulated demo events' }], responses: { 200: { description: 'DemandOverview' }, ...errorResponses(400, 401, 403) } } },
    '/admin/demand/groups': { get: { tags: ['Admin'], summary: 'Demand groups (semantically grouped searches) with searchers, unmet share, conversion, trend test, 12-week and month-on-month series, and current supply. Groups, weeks, wordings and previous counts below k are withheld.', security: [{ bearer: [] }], parameters: [{ name: 'weeks', in: 'query', schema: { type: 'integer', enum: [4, 8, 12], default: 4 } }, { name: 'scope', in: 'query', schema: { type: 'string', enum: ['REAL', 'ALL'], default: 'REAL' }, description: 'ALL also counts the flagged simulated demo events' }], responses: { 200: { description: 'DemandGroupsResponse' }, ...errorResponses(400, 401, 403) } } },
    '/admin/demand/groups/{id}': { get: { tags: ['Admin'], summary: 'One demand group: wordings, colours and garments each used by at least k people, weekly series, supply', security: [{ bearer: [] }], parameters: [{ name: 'weeks', in: 'query', schema: { type: 'integer', enum: [4, 8, 12], default: 4 } }, { name: 'scope', in: 'query', schema: { type: 'string', enum: ['REAL', 'ALL'], default: 'REAL' }, description: 'ALL also counts the flagged simulated demo events' }], responses: { 200: { description: 'DemandGroupDetail' }, ...errorResponses(400, 401, 403, 404) } } },
    '/admin/demand/attributes': { get: { tags: ['Admin'], summary: 'Most searched materials, designs and colours (share of searchers) next to purchase share; purchase demand by category', security: [{ bearer: [] }], parameters: [{ name: 'weeks', in: 'query', schema: { type: 'integer', enum: [4, 8, 12], default: 4 } }, { name: 'scope', in: 'query', schema: { type: 'string', enum: ['REAL', 'ALL'], default: 'REAL' }, description: 'ALL also counts the flagged simulated demo events' }], responses: { 200: { description: 'DemandAttributesResponse' }, ...errorResponses(400, 401, 403) } } },
    '/admin/demand/opportunities': { get: { tags: ['Admin'], summary: 'Ranked sourcing suggestions (SOURCE_NEW / RESTOCK / EXPAND_RANGE / IMPROVE_LISTINGS) with the evidence numbers and a template or number-checked Gemini sentence', security: [{ bearer: [] }], parameters: [{ name: 'weeks', in: 'query', schema: { type: 'integer', enum: [4, 8, 12], default: 4 } }, { name: 'scope', in: 'query', schema: { type: 'string', enum: ['REAL', 'ALL'], default: 'REAL' }, description: 'ALL also counts the flagged simulated demo events' }], responses: { 200: { description: 'DemandOpportunitiesResponse' }, ...errorResponses(400, 401, 403) } } },
    '/admin/demand/recompute': { post: { tags: ['Admin'], summary: 'Run the demand job now (grouping, aggregates, suggestions) in the AI service; waits for a run already in progress. Audited.', security: [{ bearer: [] }], responses: { 200: { description: '{ run }' }, ...errorResponses(401, 403, 503) } } },
    '/seller/forecasts': { get: { tags: ['Seller'], summary: "Demand forecasts for the signed-in seller's own active products: next N weeks expected total with 10th-90th percentile range, run-out probability at current stock (assuming no new stock), top insight. States when the model was trained on simulated history.", security: [{ bearer: [] }], responses: { 200: { description: 'SellerForecastList' }, ...errorResponses(401, 403) } } },
    '/seller/forecasts/{productId}': { get: { tags: ['Seller'], summary: 'One own product: 26 weeks of history, weekly forecast with range and cumulative run-out risk, insights, seasonality, market price position (matched-listing index, weeks with 3+ sellers). 404 for another seller\'s product.', security: [{ bearer: [] }], parameters: [{ name: 'productId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: { 200: { description: 'SellerForecastDetail' }, ...errorResponses(401, 403, 404) } } },
    '/admin/forecasts': { get: { tags: ['Admin'], summary: 'Backtest comparison of all models (WAPE, MAE, RMSE, MASE, bias, by horizon), chosen model and why, interval coverage on held-out weeks, feature importance, run-out risk counts, category outlook, market price trends', security: [{ bearer: [] }], responses: { 200: { description: 'AdminForecastOverview' }, ...errorResponses(401, 403) } } },
    '/admin/forecasts/run': { post: { tags: ['Admin'], summary: 'Run the forecasting job now in the AI service (history refresh, backtest, model choice, forecasts, price trends). Audited.', security: [{ bearer: [] }], responses: { 200: { description: 'Run result (SUCCEEDED or SKIPPED with a reason)' }, ...errorResponses(401, 403, 503) } } },
    '/orders/{id}/disputes': { get: { tags: ['Orders'], summary: 'Your issues raised on this order', security: [{ bearer: [] }], responses: { 200: { description: 'OK' }, ...errorResponses(404) } }, post: { tags: ['Orders'], summary: 'Raise an issue with ThreadKart support (one open issue per order)', security: [{ bearer: [] }], responses: { 201: { description: 'Created' }, ...errorResponses(400, 404, 409) } } },
  },
} as const;
