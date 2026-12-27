import { groq } from "@ai-sdk/groq";
import { convertToModelMessages, generateText, stepCountIs, type UIMessage } from "ai";
import { requireUser } from "@/lib/auth";
import { buildAgentTools, GENIE_SYSTEM_PROMPT } from "@/lib/agent-tools";
import { getFavorites } from "@/lib/commerce";
import { lastUserText, runPlanner } from "@/lib/planner";
import { plannerUiStream } from "@/lib/ui-stream";
import { getDb } from "@/lib/db";
import { startOrderSimulator } from "@/lib/simulator";
import { assertBrowserWrite, assertRateLimit, readJsonBody } from "@/lib/security";
import { errorResponse } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let groqBlockedUntil = 0;

function trimMessages(messages: UIMessage[]): UIMessage[] {
  return messages.slice(-10).map((message) => {
    const parts = (message.parts || []).map((part) => {
      if (part.type === "text" && part.text.length > 2000) {
        return { ...part, text: part.text.slice(0, 2000) };
      }
      return part;
    });
    return { ...message, parts };
  });
}

function tracesFromSteps(steps: Array<{ toolCalls?: Array<{ toolCallId?: string; toolName?: string; input?: unknown }>; toolResults?: Array<{ toolCallId?: string; output?: unknown; result?: unknown }> }>) {
  const traces: Array<{ tool: string; input: unknown; output: unknown }> = [];
  for (const step of steps || []) {
    for (const call of step.toolCalls || []) {
      const result = (step.toolResults || []).find((item) => item.toolCallId === call.toolCallId);
      traces.push({
        tool: call.toolName || "tool",
        input: call.input ?? {},
        output: result?.output ?? result?.result ?? null,
      });
    }
  }
  return traces;
}

function groqRateLimited(error: unknown) {
  const err = error as { statusCode?: number; message?: string; lastError?: { statusCode?: number } };
  return err.statusCode === 429 || err.lastError?.statusCode === 429 || /rate limit/i.test(String(err.message || ""));
}

export async function POST(request: Request) {
  try {
    getDb();
    startOrderSimulator();
    assertRateLimit(request, "chat", 120);
    assertBrowserWrite(request);
    const user = requireUser(request);
    const body = await readJsonBody<{ messages?: UIMessage[]; text?: string }>(request, 64_000);
    const messages = trimMessages((body.messages || []) as UIMessage[]);
    const text = lastUserText(messages as never) || String(body.text || "");
    const favorites = getFavorites(user);
    const profileBlock = `Profile: diet=${user.diet}; allergens=${user.allergens.join(",") || "none"}; city=${user.city}; budget=${user.budget ?? "none"}. Usual: ${favorites.usual_prompt || "none"}.`;

    const plannerFallback = async () => {
      const planned = await runPlanner(user, text);
      return plannerUiStream(planned.reply, planned.toolCalls);
    };

    if (!process.env.GROQ_API_KEY || Date.now() < groqBlockedUntil) {
      return plannerFallback();
    }

    try {
      const modelId = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
      const generated = await generateText({
        model: groq(modelId),
        system: `${GENIE_SYSTEM_PROMPT}\n${profileBlock}`,
        messages: await convertToModelMessages(messages),
        tools: buildAgentTools(user),
        stopWhen: stepCountIs(6),
        providerOptions: {
          groq: { reasoningEffort: "low" },
        },
      });
      const reply = generated.text?.trim() || "I could not generate a reply.";
      return plannerUiStream(reply, tracesFromSteps(generated.steps as never));
    } catch (error) {
      if (groqRateLimited(error)) groqBlockedUntil = Date.now() + 15 * 60_000;
      return plannerFallback();
    }
  } catch (error) {
    return errorResponse(error);
  }
}
