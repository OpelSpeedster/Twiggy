import { groq } from "@ai-sdk/groq";
import { convertToModelMessages, stepCountIs, streamText, type UIMessage } from "ai";
import { requireUser } from "@/lib/auth";
import { buildAgentTools, GENIE_SYSTEM_PROMPT } from "@/lib/agent-tools";
import { getFavorites } from "@/lib/commerce";
import { lastUserText, runPlanner } from "@/lib/planner";
import { plannerUiStream } from "@/lib/ui-stream";
import { getDb } from "@/lib/db";
import { startOrderSimulator } from "@/lib/simulator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    getDb();
    startOrderSimulator();
    const user = requireUser(request);
    const body = await request.json();
    const messages = (body.messages || []) as UIMessage[];
    const favorites = getFavorites(user);
    const profileBlock = `User profile: diet=${user.diet}, allergens=${JSON.stringify(user.allergens)}, city=${user.city}, budget=${user.budget ?? "none"}, address=${user.address}. Preference memory: ${JSON.stringify(favorites)}`;

    if (!process.env.GROQ_API_KEY) {
      const text = lastUserText(messages as never) || String(body.text || "");
      const planned = await runPlanner(user, text);
      return plannerUiStream(planned.reply, planned.toolCalls);
    }

    const modelId = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
    const result = streamText({
      model: groq(modelId),
      system: `${GENIE_SYSTEM_PROMPT}\n${profileBlock}`,
      messages: await convertToModelMessages(messages),
      tools: buildAgentTools(user),
      stopWhen: stepCountIs(12),
    });
    return result.toUIMessageStreamResponse();
  } catch (error) {
    const err = error as { status?: number; message?: string };
    return Response.json({ ok: false, error: err.message || "Chat failed" }, { status: err.status || 500 });
  }
}
