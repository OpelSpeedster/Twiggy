"use client";

import { FormEvent, useEffect, useState } from "react";

export function GroupOrderPage({ code }: { code: string }) {
  const [group, setGroup] = useState<any>(null);
  const [dishId, setDishId] = useState("D0001");
  const [error, setError] = useState("");
  const token = typeof window !== "undefined" ? localStorage.getItem("twiggy_token") : null;

  async function load() {
    const res = await fetch(`/api/group/${code}`);
    const data = await res.json();
    if (!res.ok) setError(data.error || "Could not load group");
    else setGroup(data.group);
  }

  useEffect(() => {
    load();
  }, [code]);

  async function act(body: Record<string, unknown>) {
    if (!token) {
      setError("Log in on the home page first, then reopen this link.");
      return;
    }
    const res = await fetch(`/api/group/${code}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) setError(data.error?.message || data.error || "Action failed");
    else {
      setError("");
      setGroup(data.group || data.data?.group);
      if (body.action === "checkout") window.location.href = "/";
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    await act({ action: "add", dish_id: dishId, quantity: 1 });
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">TG</div>
          <div>
            <h1>Group order {code}</h1>
            <p>Friends can add dishes before the host checks out.</p>
          </div>
        </div>
        <a href="/">Back to Genie</a>
      </header>
      <div className="panel auth-card stack">
        {error && <p className="bad">{error}</p>}
        <button className="btn secondary" onClick={() => act({ action: "join" })}>Join this group</button>
        <form className="row" onSubmit={add}>
          <input value={dishId} onChange={(e) => setDishId(e.target.value)} placeholder="Dish id e.g. D0001" />
          <button className="btn" type="submit">Add dish</button>
        </form>
        {group?.items?.map((item: any, idx: number) => (
          <div className="cart-item" key={idx}>
            <span>{item.display_name}: {item.quantity} × {item.name}</span>
            <span>₹{item.price * item.quantity}</span>
          </div>
        ))}
        <p>Subtotal ₹{group?.subtotal ?? 0}</p>
        <button className="btn" onClick={() => act({ action: "checkout" })}>Host checkout to my cart</button>
      </div>
    </div>
  );
}
