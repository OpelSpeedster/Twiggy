"use client";

import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";

type User = {
  id: string;
  email: string;
  name: string;
  diet: string;
  allergens: string[];
  city: string;
  budget: number | null;
  address: string;
  lat: number;
  lng: number;
};

type Cart = {
  items: Array<{ dish_id: string; name: string; quantity: number; line_total: number; unit_price: number }>;
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  grand_total: number;
  eta_minutes: number | null;
  restaurant: { name: string; is_open: boolean } | null;
  over_budget: boolean;
  high_value: boolean;
};

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: Array<{ name: string; input: unknown; output: unknown }>;
};

type Nearby = {
  id: string;
  name: string;
  cuisine: string;
  rating: number;
  delivery_eta_minutes?: number;
};

const TOKEN_KEY = "twiggy_token";

async function api(path: string, token: string | null, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(path, { ...init, headers, credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || data.error || "Request failed");
  return data;
}

function renderInline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith("**") && part.endsWith("**") ? <strong key={index}>{part.slice(2, -2)}</strong> : part,
  );
}

function AssistantText({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let table: string[][] = [];
  const flushTable = () => {
    if (!table.length) return;
    const rows = table.filter((row) => !row.every((cell) => /^:?-{3,}:?$/.test(cell.trim())));
    blocks.push(
      <table className="reply-table" key={`table-${blocks.length}`}>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) =>
                rowIndex === 0 ? (
                  <th key={cellIndex}>{renderInline(cell.trim())}</th>
                ) : (
                  <td key={cellIndex}>{renderInline(cell.trim())}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>,
    );
    table = [];
  };

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      table.push(trimmed.slice(1, -1).split("|"));
      continue;
    }
    flushTable();
    if (!trimmed) {
      blocks.push(<div className="reply-gap" key={`gap-${blocks.length}`} />);
    } else if (/^[-*]\s+/.test(trimmed)) {
      blocks.push(<div key={`item-${blocks.length}`}>• {renderInline(trimmed.replace(/^[-*]\s+/, ""))}</div>);
    } else {
      blocks.push(<div key={`line-${blocks.length}`}>{renderInline(line)}</div>);
    }
  }
  flushTable();
  return <div className="reply">{blocks}</div>;
}

function applyStreamEvent(
  event: Record<string, unknown>,
  state: { text: string; tools: ChatMessage["tools"]; pending: Map<string, { name: string; input: unknown }> },
) {
  if (event.type === "text-delta") state.text += String(event.delta || "");
  if (event.type === "error") state.text = String(event.errorText || event.error || "Chat failed");
  if (event.type === "tool-input-available") {
    state.pending.set(String(event.toolCallId), { name: String(event.toolName), input: event.input });
  }
  if (event.type === "tool-output-available") {
    const start = state.pending.get(String(event.toolCallId));
    state.tools.push({ name: start?.name || "tool", input: start?.input, output: event.output });
  }
}

export function GenieApp() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [authError, setAuthError] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Array<{ order_id: string; status: string; grand_total: number }>>([]);
  const [chips, setChips] = useState<string[]>([]);
  const [nearby, setNearby] = useState<Nearby[]>([]);
  const [favorites, setFavorites] = useState<{ usual_prompt?: string | null }>({});
  const [weather, setWeather] = useState("");
  const [tts, setTts] = useState(false);
  const [listening, setListening] = useState(false);
  const [liveStatus, setLiveStatus] = useState("");
  const [pane, setPane] = useState<"chat" | "cart" | "profile">("chat");
  const bottomRef = useRef<HTMLDivElement>(null);
  const announcedStatus = useRef<Record<string, string>>({});

  async function refreshSide(nextToken = token) {
    const data = await api("/api/bootstrap", nextToken);
    setUser(data.user);
    setCart(data.cart);
    setOrders(data.orders || []);
    setChips(data.chips || []);
    setNearby(data.nearby || []);
    setFavorites(data.favorites || {});
    setWeather(data.weather?.summary || "");
  }

  useEffect(() => {
    const stored = localStorage.getItem(TOKEN_KEY);
    if (stored) setToken(stored);
    refreshSide(stored).catch(() => {
      localStorage.removeItem(TOKEN_KEY);
      setToken(null);
      setUser(null);
    });
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  useEffect(() => {
    const active = orders.find((order) => !["DELIVERED", "CANCELLED"].includes(order.status));
    if (!active) return;
    const abort = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/orders/${active.order_id}/stream`, {
          credentials: "include",
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          signal: abort.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const chunks = buffer.split("\n\n");
          buffer = chunks.pop() || "";
          for (const chunk of chunks) {
            const line = chunk.split("\n").find((item) => item.startsWith("data:"));
            if (!line) continue;
            const payload = JSON.parse(line.slice(5).trim());
            if (!payload.ok) continue;
            const status = String(payload.data.status);
            const label = status.replaceAll("_", " ");
            setLiveStatus(label);
            setOrders((prev) =>
              prev.map((order) => (order.order_id === payload.data.order_id ? { ...order, status } : order)),
            );
            if (announcedStatus.current[payload.data.order_id] !== status) {
              announcedStatus.current[payload.data.order_id] = status;
              setMessages((prev) => [
                ...prev,
                {
                  id: crypto.randomUUID(),
                  role: "assistant",
                  text: `Order ${String(payload.data.order_id).slice(0, 12)} is now ${label}.`,
                  tools: [],
                },
              ]);
            }
          }
        }
      } catch {
        /* stream closed or aborted */
      }
    })();
    return () => abort.abort();
  }, [orders, token]);

  async function submitAuth(event: FormEvent) {
    event.preventDefault();
    setAuthError("");
    try {
      const path = mode === "login" ? "/api/auth/login" : "/api/auth/signup";
      const data = await api(path, null, {
        method: "POST",
        body: JSON.stringify({ email, password, name, diet: "veg", city: "Bengaluru" }),
      });
      localStorage.setItem(TOKEN_KEY, data.token);
      setToken(data.token);
      setUser(data.user);
      await refreshSide(data.token);
    } catch (error) {
      setAuthError((error as Error).message);
    }
  }

  async function saveProfile(patch: Partial<User>) {
    const data = await api("/api/profile", token, { method: "PATCH", body: JSON.stringify(patch) });
    setUser(data.user);
    await refreshSide(token);
  }

  async function send(text: string) {
    if (!text.trim() || busy) return;
    const userMessage: ChatMessage = { id: crypto.randomUUID(), role: "user", text, tools: [] };
    const assistantId = crypto.randomUUID();
    const history = [...messages, userMessage];
    setMessages([...history, { id: assistantId, role: "assistant", text: "", tools: [] }]);
    setInput("");
    setBusy(true);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          messages: history.map((message) => ({
            id: message.id,
            role: message.role,
            parts: [{ type: "text", text: message.text }],
          })),
        }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Chat failed");
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      const state = { text: "", tools: [] as ChatMessage["tools"], pending: new Map<string, { name: string; input: unknown }>() };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            applyStreamEvent(JSON.parse(payload), state);
            setMessages((prev) =>
              prev.map((message) =>
                message.id === assistantId ? { ...message, text: state.text, tools: [...state.tools] } : message,
              ),
            );
          } catch {
            /* ignore partial JSON */
          }
        }
      }
      if (!state.text) {
        setMessages((prev) =>
          prev.map((message) => (message.id === assistantId ? { ...message, text: "I could not generate a reply." } : message)),
        );
      }
      if (tts && "speechSynthesis" in window && state.text) {
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(state.text));
      }
      await refreshSide(token);
    } catch (error) {
      setMessages((prev) =>
        prev.map((message) =>
          message.id === assistantId ? { ...message, text: (error as Error).message } : message,
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  function startVoice() {
    const SpeechRecognition =
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognition }).webkitSpeechRecognition ||
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognition }).SpeechRecognition;
    if (!SpeechRecognition) {
      alert("Voice input is not supported in this browser.");
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = "en-IN";
    recognition.onresult = (event: SpeechRecognitionEvent) => {
      const transcript = event.results[0][0].transcript;
      setInput(transcript);
      send(transcript);
    };
    recognition.onend = () => setListening(false);
    setListening(true);
    recognition.start();
  }

  async function createGroup() {
    const data = await api("/api/group", token, { method: "POST", body: "{}" });
    window.location.href = data.group.share_path;
  }

  async function changeQty(dishId: string, quantity: number) {
    await api("/api/cart", token, { method: "POST", body: JSON.stringify({ dish_id: dishId, quantity }) });
    await refreshSide(token);
  }

  async function logout() {
    await api("/api/auth/logout", token, { method: "POST", body: "{}" }).catch(() => undefined);
    localStorage.removeItem(TOKEN_KEY);
    setUser(null);
    setToken(null);
    setMessages([]);
  }

  if (!user) {
    return (
      <div className="auth-layout">
        <section className="auth-hero">
          <div className="brand">
            <div className="brand-mark">TG</div>
            <div>
              <h1 style={{ fontSize: "1.2rem" }}>Twiggy Genie</h1>
              <p>Order with guardrails, not guesswork.</p>
            </div>
          </div>
          <h1>Dinner, decided with care.</h1>
          <p>
            Ask in English or Hinglish. Genie searches live kitchens, respects your diet and allergens,
            previews the cart, and waits for your yes before anything is placed.
          </p>
          <div className="hero-pills">
            <span>Allergen lock</span>
            <span>Diet lock</span>
            <span>Confirm before pay</span>
            <span>Live tracking</span>
          </div>
        </section>
        <form className="auth-card stack" onSubmit={submitAuth}>
          <h2>{mode === "login" ? "Welcome back" : "Create your kitchen pass"}</h2>
          {authError && <div className="error-banner">{authError}</div>}
          {mode === "signup" && (
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            </label>
          )}
          <label>
            Email
            <input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </label>
          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
            />
          </label>
          <button className="btn" type="submit">
            {mode === "login" ? "Log in" : "Sign up"}
          </button>
          <button className="btn ghost" type="button" onClick={() => setMode(mode === "login" ? "signup" : "login")}>
            {mode === "login" ? "Need an account?" : "Have an account?"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">TG</div>
          <div>
            <h1>Twiggy Genie</h1>
            <p>
              {user.city} · {user.diet} · {user.allergens.join(", ") || "no allergens"}
              {weather ? ` · ${weather}` : ""}
            </p>
          </div>
        </div>
        <div className="row">
          {liveStatus && <span className="status-pill">{liveStatus}</span>}
          <button className="btn secondary" onClick={createGroup}>
            Group order
          </button>
          <button className="btn ghost" onClick={logout}>
            Log out
          </button>
        </div>
      </header>

      <div className="workspace">
        <aside className={`panel panel-body stack ${pane !== "profile" ? "hide-mobile" : ""}`}>
          <h2>Your table</h2>
          <label>
            Diet
            <select value={user.diet} onChange={(e) => saveProfile({ diet: e.target.value })}>
              <option value="veg">veg</option>
              <option value="jain">jain</option>
              <option value="eggetarian">eggetarian</option>
              <option value="nonveg">nonveg</option>
            </select>
          </label>
          <label>
            City
            <select value={user.city} onChange={(e) => saveProfile({ city: e.target.value })}>
              {["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"].map((city) => (
                <option key={city}>{city}</option>
              ))}
            </select>
          </label>
          <label>
            Allergens
            <input
              defaultValue={user.allergens.join(", ")}
              onBlur={(e) =>
                saveProfile({ allergens: e.target.value.split(",").map((item) => item.trim()).filter(Boolean) })
              }
            />
          </label>
          <label>
            Budget
            <input
              type="number"
              defaultValue={user.budget ?? ""}
              onBlur={(e) => saveProfile({ budget: e.target.value ? Number(e.target.value) : null })}
            />
          </label>
          <label>
            Address
            <input defaultValue={user.address} onBlur={(e) => saveProfile({ address: e.target.value })} />
          </label>
          {favorites.usual_prompt && <p className="ok">{favorites.usual_prompt}</p>}
          <label className="row">
            <input type="checkbox" checked={tts} onChange={(e) => setTts(e.target.checked)} />
            Read replies aloud
          </label>
        </aside>

        <section className={`panel chat ${pane !== "chat" ? "hide-mobile" : ""}`}>
          <div className="nearby">
            {nearby.map((kitchen) => (
              <button
                key={kitchen.id}
                className="kitchen"
                onClick={() => send(`show me the menu at ${kitchen.name}`)}
              >
                <strong>{kitchen.name}</strong>
                <span className="muted">
                  {kitchen.cuisine} · {kitchen.rating.toFixed(1)} · {kitchen.delivery_eta_minutes ?? "—"} min
                </span>
              </button>
            ))}
          </div>
          <div className="chips">
            {chips.map((chip) => (
              <button key={chip} className="chip" onClick={() => send(chip)}>
                {chip}
              </button>
            ))}
          </div>
          <div className="messages">
            {messages.length === 0 && (
              <div className="bubble assistant">
                Namaste {user.name}. Tell me a craving, a budget, or “something nice” and I will ask before I assume.
              </div>
            )}
            {messages.map((message) => (
              <div key={message.id} className={`bubble ${message.role}`}>
                {message.role === "assistant" && message.text ? (
                  <AssistantText text={message.text} />
                ) : (
                  message.text || (busy ? "…" : "")
                )}
                {message.tools.length > 0 && (
                  <div className="trace">
                    {message.tools.map((tool, idx) => (
                      <details key={idx}>
                        <summary>{tool.name}</summary>
                        <pre>{JSON.stringify({ input: tool.input, output: tool.output }, null, 2)}</pre>
                      </details>
                    ))}
                  </div>
                )}
              </div>
            ))}
            <div ref={bottomRef} />
          </div>
          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              send(input);
            }}
          >
            <button className="btn secondary" type="button" onClick={startVoice}>
              {listening ? "Listening" : "Mic"}
            </button>
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="bhai kuch spicy veg mangwa de 300 ke andar"
            />
            <button className="btn" type="submit" disabled={busy}>
              Send
            </button>
            <button className="btn ghost" type="button" onClick={() => send("yes")}>
              Yes
            </button>
          </form>
        </section>

        <aside className={`panel panel-body ${pane !== "cart" ? "hide-mobile" : ""}`}>
          <h2>Live cart</h2>
          {!cart?.items.length && <p className="muted">Cart is empty. Ask Genie or pick a kitchen.</p>}
          {cart?.restaurant && (
            <p>
              {cart.restaurant.name} · {cart.restaurant.is_open ? "open" : "closed"}
            </p>
          )}
          {cart?.items.map((item) => (
            <div className="cart-item" key={item.dish_id}>
              <div>
                <div>{item.name}</div>
                <div className="qty">
                  <button type="button" onClick={() => changeQty(item.dish_id, item.quantity - 1)}>
                    −
                  </button>
                  <span>{item.quantity}</span>
                  <button type="button" onClick={() => changeQty(item.dish_id, item.quantity + 1)}>
                    +
                  </button>
                </div>
              </div>
              <span>₹{item.line_total}</span>
            </div>
          ))}
          {cart && cart.items.length > 0 && (
            <div className="totals">
              <div>Subtotal ₹{cart.subtotal}</div>
              <div>Delivery ₹{cart.delivery_fee}</div>
              <div>Taxes ₹{cart.taxes}</div>
              <strong>Total ₹{cart.grand_total}</strong>
              {cart.eta_minutes != null && <div className="muted">ETA {cart.eta_minutes} min</div>}
              {cart.over_budget && <div className="bad">Over your budget</div>}
              {cart.high_value && <div className="bad">High-value order over ₹2,000</div>}
              <button className="btn" onClick={() => send("yes")}>
                Review and confirm
              </button>
            </div>
          )}
          <h3 style={{ marginTop: 18 }}>Orders</h3>
          {orders.length === 0 && <p className="muted">No orders yet.</p>}
          {orders.map((order) => (
            <div className="order-item" key={order.order_id}>
              <span>{order.order_id.slice(0, 12)}</span>
              <span className="status-pill">{order.status.replaceAll("_", " ")}</span>
            </div>
          ))}
        </aside>
      </div>

      <nav className="mobile-tabs">
        <button className="btn ghost" onClick={() => setPane("profile")}>
          Profile
        </button>
        <button className="btn ghost" onClick={() => setPane("chat")}>
          Genie
        </button>
        <button className="btn ghost" onClick={() => setPane("cart")}>
          Cart
        </button>
      </nav>
    </div>
  );
}

interface SpeechRecognition extends EventTarget {
  lang: string;
  start: () => void;
  onresult: ((event: SpeechRecognitionEvent) => void) | null;
  onend: (() => void) | null;
}
interface SpeechRecognitionEvent {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
