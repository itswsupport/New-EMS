import { Notice } from "./Panel";

/** Messages that mean "the database could not be reached", as opposed to a
    query or a page bug that happened after connecting. */
const CONNECTION =
  /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ECONNRESET|No database configured|DATABASE_URL|connection terminated|timeout exceeded when trying to connect/i;

/**
 * Postgres is deliberately unpublished on the EMS host, so "can't connect" is the
 * expected first-run state on a dev machine: there, say how to fix it rather than
 * printing a stack trace. In production the same screen is seen by every viewer
 * of the dashboard, so it carries no error text, host or setup detail — those go
 * to the server log only.
 */
export default function DbError({ error }: { error: unknown }) {
  const message = error instanceof Error ? error.message : String(error);
  // A refused connection can arrive as an AggregateError with an empty message
  // and the real cause in `code` or in its nested errors, so look there too.
  const detail = (e: unknown): string => {
    const o = e as { message?: unknown; code?: unknown; errors?: unknown[] } | null;
    if (!o || typeof o !== "object") return String(e);
    return [o.message, o.code, ...(Array.isArray(o.errors) ? o.errors.map(detail) : [])].join(" ");
  };
  const connection = CONNECTION.test(detail(error));
  console.error("[ems-ui] page failed to load:", error);

  if (process.env.NODE_ENV === "production") {
    return (
      <div className="pt-4">
        <Notice kind="error">
          <span>
            <strong className="font-medium text-foreground">
              {connection ? "The dashboard cannot reach its database." : "This page could not be loaded."}
            </strong>{" "}
            Please try again in a minute. If it keeps happening, contact the EMS administrator.
          </span>
        </Notice>
      </div>
    );
  }

  return (
    <div className="pt-4">
      <Notice kind="error">
        <span>
          <strong className="font-medium text-foreground">
            {connection ? "Cannot reach Postgres." : "This page failed while loading."}
          </strong>{" "}
          <code className="normal-case">{message}</code>
        </span>
      </Notice>

      {connection && (
        <section className="bg-card border border-border rounded-lg p-4">
          <h2 className="text-[11px] font-medium text-muted-foreground tracking-wide mb-2">
            Getting connected
          </h2>
          <p className="text-[11.5px] leading-relaxed text-muted-foreground mb-3">
            Port 5432 is not published on 192.168.100.30 by design — the compose stack
            keeps the database on the internal ems-net bridge. Two steps to develop
            against real data:
          </p>
          <pre className="normal-case overflow-x-auto rounded-sm border border-border bg-secondary p-3 text-[11px] leading-relaxed text-muted-foreground">
{`# 1. On the EMS host, tunnel straight to the container's bridge IP
docker inspect ems-postgres --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}'

# 2. From Windows
ssh -f -N -L 5432:<CONTAINER_IP>:5432 root@192.168.100.30

# 3. Set DATABASE_URL in ems-ui/.env.local
#    password: /opt/ems-edge-platform/secrets/db_password.txt`}
          </pre>
        </section>
      )}
    </div>
  );
}
