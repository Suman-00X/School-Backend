import http from "node:http";
import net from "node:net";

/* Protocol-faithful stand-ins for the production services the drivers talk to (AUD-026),
   in-process and without extra dependencies: the drivers run their real client code
   (AWS SDK, nodemailer, fetch) against them. */

const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

const readBody = req =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });

/* ---------- S3 (path-style: /bucket/key) ----------
   Stores objects in memory with their content type and server-side encryption header.
   GET without an Authorization header must be a presigned URL: SigV4 query parameters with
   our access key, not expired (X-Amz-Date + X-Amz-Expires), else 403 like S3.
   `failNext(status, times)` makes the next `times` requests fail (default 1). */
export const startFakeS3 = async ({ accessKeyId }) => {
  const objects = new Map();
  const requests = [];
  let failure = null;
  let failures = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://s3.local");
    const body = await readBody(req);
    requests.push({ method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers });
    const xml = (status, code, message) => {
      res.writeHead(status, { "content-type": "application/xml" });
      res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${message}</Message></Error>`);
    };
    if (failures > 0) {
      failures--;
      return xml(failure, failure === 403 ? "AccessDenied" : "InternalError", "Injected failure");
    }
    const auth = req.headers.authorization ?? "";
    const presigned = url.searchParams.get("X-Amz-Algorithm") === "AWS4-HMAC-SHA256";
    if (presigned) {
      const credential = url.searchParams.get("X-Amz-Credential") ?? "";
      const stamp = url.searchParams.get("X-Amz-Date") ?? "";
      const expires = Number(url.searchParams.get("X-Amz-Expires"));
      const signedAt = Date.parse(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"));
      if (!credential.startsWith(`${accessKeyId}/`) || !url.searchParams.get("X-Amz-Signature"))
        return xml(403, "AccessDenied", "Bad presigned URL");
      if (!(signedAt + expires * 1000 > Date.now())) return xml(403, "AccessDenied", "Request has expired");
    } else if (!auth.startsWith("AWS4-HMAC-SHA256 ") || !auth.includes(`Credential=${accessKeyId}/`)) {
      return xml(403, "AccessDenied", "Missing or foreign credentials");
    }
    const key = decodeURIComponent(url.pathname);
    if (req.method === "PUT") {
      objects.set(key, {
        body,
        contentType: req.headers["content-type"],
        encryption: req.headers["x-amz-server-side-encryption"] ?? null
      });
      res.writeHead(200, { etag: '"fake"' });
      return res.end();
    }
    if (req.method === "GET") {
      const object = objects.get(key);
      if (!object) return xml(404, "NoSuchKey", "The specified key does not exist.");
      const disposition = url.searchParams.get("response-content-disposition");
      res.writeHead(200, {
        "content-type": object.contentType ?? "application/octet-stream",
        "content-length": object.body.length,
        ...(disposition && { "content-disposition": disposition })
      });
      return res.end(object.body);
    }
    if (req.method === "DELETE") {
      objects.delete(key);
      res.writeHead(204);
      return res.end();
    }
    return xml(405, "MethodNotAllowed", req.method);
  });
  const port = await listen(server);
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    requests,
    failNext: (status, times = 1) => {
      failure = status;
      failures = times;
    },
    close: () => new Promise(resolve => server.close(resolve))
  };
};

/* ---------- SMTP (RFC 5321, no TLS, no AUTH) ----------
   Records each message: envelope (MAIL FROM, RCPT TO) and the raw DATA. */
export const startFakeSmtp = async () => {
  const messages = [];
  const server = net.createServer(socket => {
    let buffer = "";
    let data = null;
    let envelope = { from: null, to: [] };
    const reply = line => socket.write(`${line}\r\n`);
    reply("220 fake-smtp ready");
    socket.on("data", chunk => {
      buffer += chunk.toString("utf8");
      while (true) {
        if (data !== null) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          data += buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          messages.push({ ...envelope, raw: data.replace(/^\.\./gm, ".") });
          data = null;
          envelope = { from: null, to: [] };
          reply("250 OK: queued");
          continue;
        }
        const at = buffer.indexOf("\r\n");
        if (at === -1) return;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === "EHLO") {
          reply("250-fake-smtp");
          reply("250 8BITMIME");
        } else if (verb === "HELO") reply("250 fake-smtp");
        else if (verb === "MAIL") {
          envelope.from = /<([^>]*)>/.exec(line)?.[1] ?? null;
          reply("250 OK");
        } else if (verb === "RCPT") {
          envelope.to.push(/<([^>]*)>/.exec(line)?.[1]);
          reply("250 OK");
        } else if (verb === "DATA") {
          data = "";
          reply("354 End data with <CR><LF>.<CR><LF>");
        } else if (verb === "RSET") {
          envelope = { from: null, to: [] };
          reply("250 OK");
        } else if (verb === "NOOP") reply("250 OK");
        else if (verb === "QUIT") {
          reply("221 Bye");
          socket.end();
          return;
        } else reply("502 Command not implemented");
      }
    });
    socket.on("error", () => {});
  });
  const port = await listen(server);
  return { url: `smtp://127.0.0.1:${port}`, messages, close: () => new Promise(resolve => server.close(resolve)) };
};

/* ---------- any HTTP API ----------
   `handler(request) -> { status, body, delayMs }` decides each answer; every request is kept
   (method, path, headers, parsed JSON body). */
export const startFakeHttp = async handler => {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer(async (req, res) => {
    const raw = await readBody(req);
    let json = null;
    try {
      json = raw.length ? JSON.parse(raw.toString()) : null;
    } catch {
      json = null;
    }
    const request = { method: req.method, path: req.url, headers: req.headers, body: json };
    requests.push(request);
    const answer = (await handler(request)) ?? { status: 200, body: {} };
    if (answer.delayMs) await new Promise(resolve => setTimeout(resolve, answer.delayMs));
    if (res.destroyed) return;
    res.writeHead(answer.status ?? 200, { "content-type": "application/json" });
    res.end(JSON.stringify(answer.body ?? {}));
  });
  server.on("connection", socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  const port = await listen(server);
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise(resolve => server.close(resolve));
    }
  };
};
