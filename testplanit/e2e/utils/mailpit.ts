/**
 * Reads the mail the app sent during a test from Mailpit, the catch-all mail
 * server of docker-compose.e2e.yml (web API on port 8025).
 */
const MAILPIT_URL = (
  process.env.MAILPIT_URL || "http://localhost:8025"
).replace(/\/$/, "");

export interface CaughtMessage {
  subject: string;
  text: string;
  html: string;
}

/** True when Mailpit answers; specs that read mail skip otherwise. */
export async function isMailpitReachable(): Promise<boolean> {
  try {
    const res = await fetch(`${MAILPIT_URL}/api/v1/info`, {
      signal: AbortSignal.timeout(3_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Every message Mailpit holds for one recipient, newest first. */
export async function messagesTo(address: string): Promise<CaughtMessage[]> {
  const query = encodeURIComponent(`to:"${address}"`);
  const res = await fetch(`${MAILPIT_URL}/api/v1/search?query=${query}`);
  if (!res.ok) throw new Error(`Mailpit search failed: ${res.status}`);
  const { messages = [] } = (await res.json()) as {
    messages?: { ID: string }[];
  };
  return Promise.all(
    messages.map(async ({ ID }) => {
      const detail = await fetch(`${MAILPIT_URL}/api/v1/message/${ID}`);
      if (!detail.ok) throw new Error(`Mailpit read failed: ${detail.status}`);
      const body = (await detail.json()) as {
        Subject?: string;
        Text?: string;
        HTML?: string;
      };
      return {
        subject: body.Subject ?? "",
        text: body.Text ?? "",
        html: body.HTML ?? "",
      };
    })
  );
}

/** Waits for the first message to a recipient and returns it. */
export async function waitForMessageTo(
  address: string,
  timeoutMs = 20_000
): Promise<CaughtMessage> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [message] = await messagesTo(address);
    if (message) return message;
    if (Date.now() > deadline) {
      throw new Error(`No mail for ${address} within ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
