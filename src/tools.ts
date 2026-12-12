import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  DISCLAIMER,
  accountAge,
  explainScoreChange,
  hardInquiries,
  negativeItems,
  scoreHistory,
  upcomingDropoffs,
  utilization,
} from "./analysis.js";
import { addMonths, toISO } from "./dates.js";
import { EXAMPLE_NOTICE, type CreditProvider } from "./providers/provider.js";
import { NotFoundError, type CreditSnapshot, type Tradeline } from "./types.js";

const DEFAULT_MODEL = "VantageScore 3.0";

const ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const bureauSchema = z.enum(["equifax", "experian", "transunion"]);
const snapshotId = z.string().optional().describe("Report pull id from list_snapshots; defaults to the latest");

export function registerTools(server: McpServer, provider: CreditProvider, now: () => Date): void {
  const today = (): string => toISO(now());

  function ok(data: Record<string, unknown>): CallToolResult {
    const body = {
      ...(provider.isExample ? { notice: EXAMPLE_NOTICE } : {}),
      disclaimer: DISCLAIMER,
      ...data,
    };
    return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }], structuredContent: body };
  }

  function fail(error: unknown): CallToolResult {
    const message =
      error instanceof NotFoundError
        ? `${error.message}. Use list_snapshots (or list_accounts) to see valid ids.`
        : "The credit data provider failed to return the requested data.";
    return { content: [{ type: "text", text: message }], isError: true };
  }

  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    inputSchema: S,
    handler: (args: z.infer<z.ZodObject<S>>) => Promise<Record<string, unknown>>,
  ): void {
    const shape: z.ZodRawShape = inputSchema;
    server.registerTool(name, { description, inputSchema: shape, annotations: { title: name, ...ANNOTATIONS } }, async (args): Promise<CallToolResult> => {
      try {
        return ok(await handler(args as z.infer<z.ZodObject<S>>));
      } catch (error) {
        return fail(error);
      }
    });
  }

  const withSnapshot = async (id: string | undefined, fn: (s: CreditSnapshot) => Record<string, unknown>) => {
    const s = await provider.getSnapshot(id);
    return { snapshotId: s.id, pulledOn: s.pulledOn, ...fn(s) };
  };

  const summarize = ({ paymentHistory, ...rest }: Tradeline) => ({
    ...rest,
    latePayments: paymentHistory.filter((p) => p.status !== "ok" && p.status !== "na").length,
  });

  tool("get_scores", "Credit scores per bureau (model, range, reason factors) for a report pull.", { snapshot_id: snapshotId }, ({ snapshot_id }) =>
    withSnapshot(snapshot_id, (s) => ({ scores: s.scores })),
  );

  tool(
    "score_history",
    "Score over time per bureau for one scoring model, with min, max and net change.",
    {
      bureau: bureauSchema.optional(),
      model: z.string().optional().describe(`Scoring model, default "${DEFAULT_MODEL}"`),
      months: z.number().int().min(1).max(120).default(12).describe("How many months back to include"),
    },
    async ({ bureau, model, months }) => {
      const since = addMonths(today(), -months);
      const infos = (await provider.listSnapshots()).filter((i) => i.pulledOn >= since);
      const snapshots = await Promise.all(infos.map((i) => provider.getSnapshot(i.id)));
      const chosen = model ?? DEFAULT_MODEL;
      const series = scoreHistory(snapshots, chosen).filter((s) => !bureau || s.bureau === bureau);
      return { model: chosen, months, series };
    },
  );

  tool(
    "explain_score_change",
    "Explain why scores changed between two report pulls (default: previous vs latest). Drivers are a heuristic; only the score delta is numeric.",
    {
      from_snapshot_id: z.string().optional().describe("Older pull id"),
      to_snapshot_id: z.string().optional().describe("Newer pull id"),
    },
    async ({ from_snapshot_id, to_snapshot_id }) => {
      const infos = await provider.listSnapshots();
      const toId = to_snapshot_id ?? infos[0]?.id;
      const fromId = from_snapshot_id ?? infos.find((i) => i.id !== toId)?.id;
      if (!fromId || !toId) throw new NotFoundError("At least two report pulls are needed to explain a change");
      const [a, b] = await Promise.all([provider.getSnapshot(fromId), provider.getSnapshot(toId)]);
      const [older, newer] = a.pulledOn <= b.pulledOn ? [a, b] : [b, a];
      const { disclaimer: heuristicNote, ...explanation } = explainScoreChange(older, newer);
      return { ...explanation, heuristicNote };
    },
  );

  tool("list_snapshots", "Available credit report pulls, newest first.", {}, async () => ({
    snapshots: await provider.listSnapshots(),
  }));

  tool(
    "list_accounts",
    "Tradeline summary (creditor, type, status, balance, limit). Use get_account for payment history.",
    { status: z.enum(["open", "closed", "all"]).default("all"), snapshot_id: snapshotId },
    ({ status, snapshot_id }) =>
      withSnapshot(snapshot_id, (s) => ({
        accounts: s.tradelines
          .filter((t) => status === "all" || (status === "open") === (t.status === "open"))
          .map(summarize),
      })),
  );

  tool(
    "get_account",
    "One tradeline with its 24-month payment history.",
    { account_id: z.string().min(1), snapshot_id: snapshotId },
    async ({ account_id, snapshot_id }) => {
      const s = await provider.getSnapshot(snapshot_id);
      const account = s.tradelines.find((t) => t.id === account_id);
      if (!account) throw new NotFoundError(`No account with id "${account_id}" in snapshot ${s.id}`);
      return { snapshotId: s.id, account };
    },
  );

  tool(
    "utilization_summary",
    "Revolving credit utilization overall and per card, with pay-down amounts to reach 30% and 10%.",
    { snapshot_id: snapshotId },
    ({ snapshot_id }) => withSnapshot(snapshot_id, (s) => ({ ...utilization(s) })),
  );

  tool(
    "negative_items",
    "Late payments, charge-offs, collections and public records with severity.",
    { snapshot_id: snapshotId },
    ({ snapshot_id }) => withSnapshot(snapshot_id, (s) => ({ items: negativeItems(s) })),
  );

  tool(
    "hard_inquiries",
    "Hard inquiries from the last 24 months, whether still scored, and when they drop off.",
    { snapshot_id: snapshotId },
    ({ snapshot_id }) => withSnapshot(snapshot_id, (s) => ({ inquiries: hardInquiries(s, today()) })),
  );

  tool(
    "upcoming_dropoffs",
    "Items that will age off the latest report soon (dates are approximate).",
    { within_months: z.number().int().min(1).max(120).default(12) },
    async ({ within_months }) => {
      const s = await provider.getSnapshot();
      return { snapshotId: s.id, withinMonths: within_months, dropoffs: upcomingDropoffs(s, today(), within_months) };
    },
  );

  tool(
    "account_age_summary",
    "Average, oldest and newest age of open accounts.",
    { snapshot_id: snapshotId },
    ({ snapshot_id }) => withSnapshot(snapshot_id, (s) => ({ accountAge: accountAge(s, today()) })),
  );

  tool("data_sources", "Which data provider is in use, whether it is example data, the last pull date, and what is not exposed.", {}, async () => {
    const [latest] = await provider.listSnapshots();
    return {
      provider: provider.name,
      isExample: provider.isExample,
      lastPulledOn: latest?.pulledOn ?? null,
      readOnly: true,
      notExposed: [
        "SSN, date of birth, address or any consumer identity",
        "full account numbers",
        "any write, dispute, freeze or new bureau pull",
      ],
    };
  });
}
