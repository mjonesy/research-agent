import "dotenv/config";
import Anthropic from "@anthropic-ai/sdk";
import readline from "node:readline/promises";

const MODEL = "claude-opus-4-8";
const MAX_TOOL_ITERATIONS = 8;

const TAVILY_API_KEY = process.env.TAVILY_API_KEY;
if (!TAVILY_API_KEY) {
  console.error("Missing TAVILY_API_KEY in environment (see .env.example).");
  process.exit(1);
}

// ---------------------------------------------------------------------------
// The tool: search_web(query) via the Tavily API
// ---------------------------------------------------------------------------

interface TavilyResult {
  title: string;
  url: string;
  content: string;
}

async function searchWeb(query: string): Promise<TavilyResult[]> {
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: TAVILY_API_KEY,
      query,
      max_results: 5,
    }),
  });

  if (!response.ok) {
    throw new Error(`Tavily search failed: ${response.status} ${await response.text()}`);
  }

  const data = (await response.json()) as { results: TavilyResult[] };
  return data.results;
}

const searchWebTool: Anthropic.Tool = {
  name: "search_web",
  description:
    "Search the web for current information on a topic. Returns a list of results, " +
    "each with a title, URL, and a snippet of page content. Use this whenever the " +
    "answer depends on information you don't already know or that could have " +
    "changed since your training cutoff.",
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "The search query.",
      },
    },
    required: ["query"],
  },
};

async function executeToolCall(name: string, input: unknown): Promise<string> {
  if (name === "search_web") {
    const { query } = input as { query: string };
    const results = await searchWeb(query);
    if (results.length === 0) {
      return "No results found.";
    }
    // Number results so the model can cite them as [1], [2], ... in its final answer.
    return results
      .map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\n${r.content}`)
      .join("\n\n");
  }
  return `Unknown tool: ${name}`;
}

// ---------------------------------------------------------------------------
// callModel: the one function that knows how to talk to "the model". The
// orchestration loop below only ever calls this — it has no idea whether
// the answer came from the real API or a hardcoded stand-in.
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT = `You are a research assistant. Answer the user's question using the search_web tool to find current, accurate information.

Rules:
- Use search_web whenever you need information you don't already know or that could be out of date. Issue as many searches as needed to cover the question.
- When you give your final answer, cite the source for every factual claim with an inline marker like [1], [2].
- After the answer, include a "Sources" section listing each numbered source as "[n] Title — URL".
- Only cite sources you actually retrieved via search_web. Never invent a URL.`;

// The orchestration loop only reads `content` and `stop_reason` off the
// response, so that's all this shape needs to promise. Anthropic.Message
// has more fields (id, usage, model, ...) — Pick<> keeps the contract to
// exactly what's actually used, so the mock isn't obligated to fake fields
// nobody reads.
type ModelResponse = Pick<Anthropic.Message, "content" | "stop_reason">;

type CallModel = (
  messages: Anthropic.MessageParam[],
  tools: Anthropic.Tool[],
) => Promise<ModelResponse>;

// The real implementation. The Anthropic client is constructed *inside* this
// function, not at module load — that's what lets the mock run without an
// API key at all. Swap `callModel = callModelMock` below back to this once
// billing is sorted out.
const callModelReal: CallModel = async (messages, tools) => {
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY from env
  return client.messages.create({
    model: MODEL,
    max_tokens: 4096,
    system: SYSTEM_PROMPT,
    tools,
    messages,
  });
};

// A hardcoded stand-in for the real API, shaped like a two-turn tool-use
// exchange: first "decide to search", then "answer using the result".
// It picks which canned response to return by inspecting the conversation
// history — the same signal the orchestration loop itself uses (is there a
// tool_result in there yet?) — so it behaves like a real multi-turn model
// even though nothing is actually being generated.
const callModelMock: CallModel = async (messages) => {
  const alreadySearched = messages.some(
    (message) =>
      message.role === "user" &&
      Array.isArray(message.content) &&
      message.content.some((block) => block.type === "tool_result"),
  );

  if (!alreadySearched) {
    // Turn 1: pretend the model decided it needs to search first.
    const response: ModelResponse = {
      stop_reason: "tool_use",
      content: [
        { type: "text", text: "I need to look this up before I can answer." },
        {
          type: "tool_use",
          id: "toolu_mock_01",
          name: "search_web",
          input: { query: "current population of Iceland" },
        },
      ],
    };
    return response;
  }

  // Turn 2: pretend the model read the (real) search_web result and is
  // now answering. The citation below is made up, not derived from
  // whatever search_web actually returned — good enough to exercise the
  // "final answer includes a citation" path without needing a real model.
  const response: ModelResponse = {
    stop_reason: "end_turn",
    content: [
      {
        type: "text",
        text:
          "Iceland's population is approximately 380,000 as of 2026 [1].\n\n" +
          "Sources:\n[1] Statistics Iceland — https://www.statice.is/population",
      },
    ],
  };
  return response;
};

// --- The swap point -----------------------------------------------------
// TODO: once Anthropic billing is fixed, change this one line back to
// `callModelReal` and the orchestration loop below needs no other changes.
const callModel: CallModel = callModelMock;
// --------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The orchestration loop
// ---------------------------------------------------------------------------

async function runAgent(question: string): Promise<void> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: question }];

  for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
    const response = await callModel(messages, [searchWebTool]);

    // Always echo the full assistant turn back into history, tool_use blocks included —
    // the API needs them to match up with the tool_result blocks we send next.
    messages.push({ role: "assistant", content: response.content });

    if (response.stop_reason !== "tool_use") {
      const finalText = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map((block) => block.text)
        .join("\n");
      console.log("\n" + finalText);
      return;
    }

    const toolUseBlocks = response.content.filter(
      (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
    );

    // Claude may ask for several searches in one turn — run them and reply with
    // one tool_result per tool_use, all in a single user message.
    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    for (const block of toolUseBlocks) {
      console.error(`[search_web] ${JSON.stringify(block.input)}`);
      try {
        const result = await executeToolCall(block.name, block.input);
        toolResults.push({ type: "tool_result", tool_use_id: block.id, content: result });
      } catch (err) {
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: err instanceof Error ? err.message : String(err),
          is_error: true,
        });
      }
    }

    messages.push({ role: "user", content: toolResults });
  }

  console.log("\nStopped after reaching the maximum number of tool iterations.");
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------

async function getQuestion(): Promise<string> {
  const fromArgs = process.argv.slice(2).join(" ").trim();
  if (fromArgs) return fromArgs;

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const question = await rl.question("Research question: ");
  rl.close();
  return question.trim();
}

async function main() {
  const question = await getQuestion();
  if (!question) {
    console.error("No question provided.");
    process.exit(1);
  }
  await runAgent(question);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
