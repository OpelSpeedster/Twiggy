import { requireUser } from "@/lib/auth";
import { trackOrder } from "@/lib/commerce";
import { startOrderSimulator } from "@/lib/simulator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    startOrderSimulator();
    const user = requireUser(request);
    const { id } = await context.params;
    const encoder = new TextEncoder();
    let last = "";
    const stream = new ReadableStream({
      start(controller) {
        const push = () => {
          const snapshot = trackOrder(user, id);
          const payload = JSON.stringify(snapshot);
          if (payload !== last) {
            last = payload;
            controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
          }
          if (snapshot.ok && ["DELIVERED", "CANCELLED"].includes(String(snapshot.data.status))) {
            clearInterval(timer);
            controller.close();
          }
        };
        const timer = setInterval(push, 1000);
        push();
        request.signal.addEventListener("abort", () => {
          clearInterval(timer);
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        });
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    const err = error as { status?: number; message?: string };
    return Response.json({ ok: false, error: err.message }, { status: err.status || 500 });
  }
}
