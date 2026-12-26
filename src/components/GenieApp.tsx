"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";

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
  items: Array<{ dish_id: string; name: string; quantity: number; line_total: number }>;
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

const TOKEN_KEY = "twiggy_token";

async function api(path: string, token: string | null, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || data.error || "Request failed");
  return data;
}

function parseUiStream(raw: string): { text: string; tools: ChatMessage["tools"] } {
  const tools: ChatMessage["tools"] = [];
  let text = "";
  const pending = new Map<string, { name: string; input: unknown }>();
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const event = JSON.parse(payload);
      if (event.type === "text-delta") text += event.delta || "";
      if (event.type === "tool-input-available") {
        pending.set(event.toolCallId, { name: event.toolName, input: event.input });
      }
      if (event.type === "tool-output-available") {
        const start = pending.get(event.toolCallId);
        tools.push({ name: start?.name || "tool", input: start?.input, output: event.output });
      }
    } catch {
      /* ignore partial */
    }
  }
  return { text, tools };
}

export function GenieApp() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("foodie@twiggy.local");
  const [password, setPassword] = useState("genie123");
  const [name, setName] = useState("Foodie");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Array<{ order_id: string; status: string; grand_total: number }>>([]);
  const [chips, setChips] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<{ usual_prompt?: string | null }>({});
  const [tts, setTts] = useState(false);
  const [listening, setListening] = useState(false);
  const [liveStatus, setLiveStatus] = useState<string>("");
  const bottomRef = useRef<HTMLDivElement>(null);

  const authHeaders = useMemo(() => token, [token]);

  async function refreshSide(nextToken = token) {
    if (!nextToken) return;
    const [cartRes, orderRes, suggest] = await Promise.all([
      api("/api/cart", nextToken),
      api("/api/orders", nextToken),
      api("/api/suggestions", nextToken),
    ]);
    setCart(cartRes.data);
    setOrders(orderRes.orders || []);
    setChips(suggest.chips || []);
    setFavorites(suggest.favorites || {});
  }

  useEffect(() => {
    const stored = localStorage.getItem(TOKEN_KEY);
    if (!stored) return;
    setToken(stored);
    api("/api/auth/me", stored)
      .then((data) => {
        setUser(data.user);
        return refreshSide(stored);
      })
      .catch(() => localStorage.removeItem(TOKEN_KEY));
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  useEffect(() => {
    const active = orders.find((o) => !["DELIVERED", "CANCELLED"].includes(o.status));
    if (!active || !token) return;
    const source = new EventSource(`/api/orders/${active.order_id}/stream`);
    source.onmessage = (event) => {
      const payload = JSON.parse(event.data);
      if (payload.ok) {
        setLiveStatus(`${payload.data.order_id}: ${payload.data.status}`);
        setMessages((prev) => {
          const note = `Live update: order ${payload.data.order_id} is now ${payload.data.status}.`;
          if (prev.some((m) => m.text === note)) return prev;
          return [...prev, { id: crypto.randomUUID(), role: "assistant", text: note, tools: [] }];
        });
        refreshSide(token);
      }
    };
    return () => source.close();
  }, [orders, token]);

  async function submitAuth(event: FormEvent) {
    event.preventDefault();
    const path = mode === "login" ? "/api/auth/login" : "/api/auth/signup";
    const data = await api(path, null, {
      method: "POST",
      body: JSON.stringify({ email, password, name, diet: "veg", city: "Bengaluru" }),
    });
    localStorage.setItem(TOKEN_KEY, data.token);
    setToken(data.token);
    setUser(data.user);
    await refreshSide(data.token);
  }

  async function saveProfile(patch: Partial<User>) {
    if (!token) return;
    const data = await api("/api/profile", token, { method: "PATCH", body: JSON.stringify(patch) });
    setUser(data.user);
  }

  async function send(text: string) {
    if (!token || !text.trim() || busy) return;
    const userMessage: ChatMessage = { id: crypto.randomUUID(), role: "user", text, tools: [] };
    const history = [...messages, userMessage];
    setMessages(history);
    setInput("");
    setBusy(true);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          messages: history.map((m) => ({
            id: m.id,
            role: m.role,
            parts: [{ type: "text", text: m.text }],
          })),
        }),
      });
      const raw = await res.text();
      const parsed = parseUiStream(raw);
      const reply = parsed.text || "I could not generate a reply.";
      setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: "assistant", text: reply, tools: parsed.tools }]);
      if (tts && "speechSynthesis" in window) {
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(reply));
      }
      await refreshSide(token);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "assistant", text: (error as Error).message, tools: [] },
      ]);
    } finally {
      setBusy(false);
    }
  }

  function startVoice() {
    const SpeechRecognition = (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognition }).webkitSpeechRecognition
      || (window as unknown as { SpeechRecognition?: new () => SpeechRecognition }).SpeechRecognition;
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
    if (!token) return;
    const data = await api("/api/group", token, { method: "POST", body: "{}" });
    window.location.href = data.group.share_path;
  }

  if (!user) {
    return (
      <div className="app-shell">
        <header className="topbar">
          <div className="brand">
            <div className="brand-mark">TG</div>
            <div>
              <h1>Twiggy Genie</h1>
              <p>Guarded ordering for India AI Open</p>
            </div>
          </div>
        </header>
        <form className="panel auth-card stack" onSubmit={submitAuth}>
          <h2>{mode === "login" ? "Welcome back" : "Create your kitchen pass"}</h2>
          {mode === "signup" && (
            <label>Name<input value={name} onChange={(e) => setName(e.target.value)} /></label>
          )}
          <label>Email<input value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <button className="btn" type="submit">{mode === "login" ? "Log in" : "Sign up"}</button>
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
            <p>{user.city} · {user.diet} · {user.allergens.join(", ") || "no allergens"}</p>
          </div>
        </div>
        <div className="row">
          {liveStatus && <span className="status-pill">{liveStatus}</span>}
          <button className="btn secondary" onClick={createGroup}>Group order</button>
          <button className="btn ghost" onClick={() => { localStorage.removeItem(TOKEN_KEY); setUser(null); setToken(null); }}>Log out</button>
        </div>
      </header>
      <div className="layout">
        <aside className="panel panel-body stack">
          <h2>Profile</h2>
          <label>Diet
            <select value={user.diet} onChange={(e) => saveProfile({ diet: e.target.value })}>
              <option value="veg">veg</option>
              <option value="jain">jain</option>
              <option value="eggetarian">eggetarian</option>
              <option value="nonveg">nonveg</option>
            </select>
          </label>
          <label>City
            <select value={user.city} onChange={(e) => saveProfile({ city: e.target.value })}>
              {["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"].map((city) => (
                <option key={city}>{city}</option>
              ))}
            </select>
          </label>
          <label>Allergens
            <input
              defaultValue={user.allergens.join(", ")}
              onBlur={(e) => saveProfile({ allergens: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })}
            />
          </label>
          <label>Budget
            <input
              type="number"
              defaultValue={user.budget ?? ""}
              onBlur={(e) => saveProfile({ budget: e.target.value ? Number(e.target.value) : null })}
            />
          </label>
          <label>Address
            <input defaultValue={user.address} onBlur={(e) => saveProfile({ address: e.target.value })} />
          </label>
          <p className="muted">Lat {user.lat.toFixed(4)}, Lng {user.lng.toFixed(4)}</p>
          {favorites.usual_prompt && <p className="ok">{favorites.usual_prompt}</p>}
          <label className="row">
            <input type="checkbox" checked={tts} onChange={(e) => setTts(e.target.checked)} />
            Read replies aloud
          </label>
        </aside>

        <section className="panel chat">
          <div className="chips">
            {chips.map((chip) => (
              <button key={chip} className="chip" onClick={() => send(chip)}>{chip}</button>
            ))}
          </div>
          <div className="messages">
            {messages.length === 0 && (
              <div className="bubble assistant">
                Namaste. Ask in English or Hinglish — I will search, respect your diet, preview the cart, and wait for your yes before ordering.
              </div>
            )}
            {messages.map((message) => (
              <div key={message.id} className={`bubble ${message.role}`}>
                {message.text}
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
            {busy && <div className="bubble assistant">Genie is checking the kitchen…</div>}
            <div ref={bottomRef} />
          </div>
          <form
            className="composer"
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            <button className="btn secondary" type="button" onClick={startVoice}>{listening ? "Listening" : "Mic"}</button>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="bhai kuch spicy veg mangwa de 300 ke andar" />
            <button className="btn" type="submit">Send</button>
            <button className="btn ghost" type="button" onClick={() => send("yes")}>Yes</button>
          </form>
        </section>

        <aside className="panel panel-body">
          <h2>Live cart</h2>
          {!cart?.items.length && <p className="muted">Cart is empty.</p>}
          {cart?.restaurant && <p>{cart.restaurant.name} · {cart.restaurant.is_open ? "open" : "closed"}</p>}
          {cart?.items.map((item) => (
            <div className="cart-item" key={item.dish_id}>
              <span>{item.quantity} × {item.name}</span>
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
            </div>
          )}
          <h3 style={{ marginTop: 18 }}>Orders</h3>
          {orders.map((order) => (
            <div className="order-item" key={order.order_id}>
              <span>{order.order_id.slice(0, 12)}</span>
              <span className="status-pill">{order.status}</span>
            </div>
          ))}
        </aside>
      </div>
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
