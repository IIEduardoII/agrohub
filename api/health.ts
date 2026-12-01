const headers = {
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

function json(status: number, body: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

export default {
  fetch(request: Request): Response {
    if (process.env.VERCEL_ENV !== "preview") {
      return json(404, { error: "not_found" });
    }
    if (request.method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    if (request.method !== "GET") {
      return json(405, { error: "method_not_allowed" });
    }
    return json(200, { status: "ok" });
  },
};
