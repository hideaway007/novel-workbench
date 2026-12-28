import type { Context, Next } from 'hono';

const ALLOWED_HOST_RE = /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;
const ALLOWED_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * 本地安全中间件（设计文档 15 节）：
 * - Host 只能是 127.0.0.1 或 localhost（防止 DNS 重绑定攻击）
 * - 写操作校验 Origin，并拦截 cross-site Sec-Fetch-Site
 */
export async function localSecurityMiddleware(c: Context, next: Next): Promise<Response | void> {
  const host = c.req.header('host') ?? '';
  if (!ALLOWED_HOST_RE.test(host)) {
    return c.json(
      {
        error: {
          code: 'VALIDATION',
          message: '出于本地安全考虑，只允许通过本机地址（127.0.0.1 或 localhost）访问。',
          details: null,
        },
      },
      403,
    );
  }

  if (WRITE_METHODS.has(c.req.method.toUpperCase())) {
    const secFetchSite = c.req.header('sec-fetch-site');
    if (secFetchSite && secFetchSite.toLowerCase() === 'cross-site') {
      return c.json(
        {
          error: {
            code: 'VALIDATION',
            message: '已拦截跨站写入请求，以保护本地稿件安全。',
            details: null,
          },
        },
        403,
      );
    }

    const origin = c.req.header('origin');
    if (origin && !ALLOWED_ORIGIN_RE.test(origin)) {
      return c.json(
        {
          error: {
            code: 'VALIDATION',
            message: '已拦截非本机来源的写入请求。',
            details: null,
          },
        },
        403,
      );
    }
  }

  await next();
}
