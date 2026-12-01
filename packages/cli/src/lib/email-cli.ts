import { getAuth } from "./auth";
import { getApiUrl } from "./env";

type Options = Record<string, string>;

function parseOptions(args: string[]) {
  const options: Options = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!key?.startsWith("--") || value === undefined) throw new Error(`Expected --name value, received ${key ?? "end of input"}`);
    options[key.slice(2)] = value;
  }
  return options;
}

async function request(path: string, init?: RequestInit) {
  const auth = getAuth();
  if (!auth) throw new Error("Not signed in. Start OwlCode and run /login first.");
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${auth.token}`);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await fetch(new URL(path, getApiUrl()), { ...init, headers });
  const body = await response.json().catch(() => ({ error: `Request failed (${response.status})` })) as any;
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : `Request failed (${response.status})`);
  return body;
}

function print(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

export async function runEmailCommand(args: string[]) {
  const [command = "status", ...rest] = args;
  switch (command) {
    case "status": return print(await request("/email/status"));
    case "drafts": return print(await request("/email/drafts"));
    case "history": return print(await request("/email/history"));
    case "inbox": return print(await request("/email/inbox"));
    case "research": {
      const query = rest.join(" ").trim();
      if (!query) throw new Error("Usage: owlcode email research <query>");
      return print(await request("/email/research", { method: "POST", body: JSON.stringify({ query }) }));
    }
    case "summarize": {
      const args = rest.filter((item) => item !== "--today");
      const options = parseOptions(args);
      return print(await request("/email/summarize", {
        method: "POST", body: JSON.stringify({ hours: 24, ...(options.model ? { model: options.model } : {}) }),
      }));
    }
    case "approve": {
      if (!rest[0]) throw new Error("Usage: owlcode email approve <draft-id>");
      return print(await request(`/email/drafts/${encodeURIComponent(rest[0])}/approve`, { method: "POST" }));
    }
    case "send": {
      if (!rest[0]) throw new Error("Usage: owlcode email send <draft-id>");
      return print(await request(`/email/drafts/${encodeURIComponent(rest[0])}/send`, { method: "POST" }));
    }
    case "send-test": return print(await request("/email/send-test", { method: "POST" }));
    case "draft": {
      const options = parseOptions(rest);
      if (!options.to || !options.subject || !options.body) {
        throw new Error("Usage: owlcode email draft --to address[,address] --subject text --body text [--cc address[,address]] [--html html] [--reply-to-message-id id]");
      }
      return print(await request("/email/drafts", {
        method: "POST",
        body: JSON.stringify({
          to: options.to.split(",").map((item) => item.trim()).filter(Boolean),
          cc: options.cc?.split(",").map((item) => item.trim()).filter(Boolean) ?? [],
          subject: options.subject, bodyText: options.body,
          ...(options.html ? { bodyHtml: options.html } : {}),
          ...(options["reply-to-message-id"] ? { replyToMessageId: options["reply-to-message-id"] } : {}),
        }),
      }));
    }
    default: throw new Error("Unknown email command. Use: status, draft, drafts, approve, send, send-test, inbox, summarize, research, history");
  }
}

