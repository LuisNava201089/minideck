// Pedidos HTTP crudos al panel: con node:http se puede mandar cualquier Host,
// Origin o método (fetch no deja tocar Host), o ninguno.
import { request } from "node:http";
import type { IncomingHttpHeaders } from "node:http";

export interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface RawRequest {
  method?: string;
  path: string;
  /** null = no mandar ese header. Host por defecto: 127.0.0.1:<puerto>. */
  headers?: Record<string, string | null>;
  body?: string;
}

export function raw(port: number, options: RawRequest): Promise<RawResponse> {
  const headers: Record<string, string> = {};
  const wanted = { host: `127.0.0.1:${port}`, ...options.headers };
  for (const [name, value] of Object.entries(wanted)) if (value !== null) headers[name] = value;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "GET",
        path: options.path,
        headers,
        // Sin esto Node agrega Host solo.
        setHost: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

/** Lo que manda el propio panel: Host y Origin correctos, JSON. */
export function sameOrigin(port: number): Record<string, string> {
  return { origin: `http://127.0.0.1:${port}`, "content-type": "application/json", "sec-fetch-site": "same-origin" };
}

/** Un POST legítimo a una ruta del panel. */
export function post(port: number, token: string, route: string, body: unknown): Promise<RawResponse> {
  return raw(port, { method: "POST", path: `/${token}/${route}`, headers: sameOrigin(port), body: JSON.stringify(body) });
}

export function get(port: number, token: string, route: string): Promise<RawResponse> {
  return raw(port, { path: `/${token}/${route}`, headers: { "sec-fetch-site": "same-origin" } });
}

/** Ningún header de CORS, en ninguna respuesta. */
export function corsHeaders(res: RawResponse): string[] {
  return Object.keys(res.headers).filter((name) => name.toLowerCase().startsWith("access-control-"));
}
