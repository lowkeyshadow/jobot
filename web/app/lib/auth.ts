const BEARER_PREFIX = "Bearer ";
const encoder = new TextEncoder();

async function sha256(value: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", encoder.encode(value));
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([sha256(a), sha256(b)]);
  return crypto.subtle.timingSafeEqual(left, right);
}

export async function verifyIngestAuth(
  request: Request,
  secret: string | undefined,
): Promise<boolean> {
  if (!secret) {
    return false;
  }

  const header = request.headers.get("authorization");
  if (!header || !header.startsWith(BEARER_PREFIX)) {
    return false;
  }

  const token = header.slice(BEARER_PREFIX.length).trim();
  if (!token) {
    return false;
  }

  return constantTimeEqual(token, secret);
}
