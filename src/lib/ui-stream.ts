export function plannerUiStream(reply: string, toolCalls: Array<{ tool: string; input: unknown; output: unknown }>) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const send = (obj: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
      send({ type: "start" });
      for (const call of toolCalls) {
        const toolCallId = `call_${Math.random().toString(36).slice(2, 10)}`;
        send({
          type: "tool-input-available",
          toolCallId,
          toolName: call.tool,
          input: call.input,
        });
        send({
          type: "tool-output-available",
          toolCallId,
          output: call.output,
        });
      }
      const textId = "txt_1";
      send({ type: "text-start", id: textId });
      send({ type: "text-delta", id: textId, delta: reply });
      send({ type: "text-end", id: textId });
      send({ type: "finish" });
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "x-vercel-ai-ui-message-stream": "v1",
    },
  });
}
