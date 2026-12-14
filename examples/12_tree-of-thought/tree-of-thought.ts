/**
 * Example 12: Tree of Thought (ToT) - Motivation analysis
 *
 * Run:
 *   npx tsx examples/12_tree-of-thought/tree-of-thought.ts
 */

import { getLlama, LlamaChatSession } from "node-llama-cpp";
import type { GbnfJsonObjectSchema } from "node-llama-cpp";
import { fileURLToPath } from "url";
import path from "path";
import { JsonParser } from "../../helper/json-parser.ts";
import { writeToTMotivationVisualization } from "../../helper/visualization-writers.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const debug = false;

const HYPOTHESIS_TYPES = [
    "Avoidance motivation (escaping something negative)",
    "Burnout and emotional exhaustion",
    "Growth motivation (moving toward something better)",
    "External social pressure (family, partner, society)"
];

const BEHAVIOR_INPUT =
    "A 34-year-old woman resigns from a secure office job, withdraws from friends, and starts taking long solo walks daily without explaining why.";

/** One hypothesis as the LLM develops it (matches hypothesisSchema). */
interface Hypothesis {
    name: string;
    argument: string;
    signals: string[];
    counter_evidence: string[];
}

/** The LLM's score for one hypothesis (matches scoreSchema). */
interface ScoreResult {
    explanatory_power: number;
    plausibility: number;
    falsifiability: number;
    reasoning: string;
    blind_spot: string;
}

/** The LLM's strict ranking of all hypotheses, 1-based (matches rankingSchema). */
interface RankingResult {
    ranking: number[];
    rationale: string;
}

/** The final case analysis written from the winner only (matches analysisSchema). */
interface AnalysisResult {
    summary: string;
    psychological_background: string;
    recommendation: string;
    open_questions: string[];
}

/** A hypothesis together with its score - the unit that gets pruned. */
interface ScoredHypothesis {
    hypothesis: Hypothesis;
    score: number;
    /** The formula score before calibration; set once rerankHypotheses() has run. */
    rawScore?: number;
    reasoning: string;
    blindSpot: string;
    details: {
        explanatory_power: number;
        plausibility: number;
        falsifiability: number;
    };
}

interface PruneResult {
    winner: ScoredHypothesis;
    discarded: ScoredHypothesis[];
    sorted: ScoredHypothesis[];
}

interface ToTResult {
    behavior: string;
    winner: ScoredHypothesis;
    discarded: ScoredHypothesis[];
    analysis: AnalysisResult;
}

const systemPrompt = `You are a careful psychology analysis assistant.
You always return valid JSON only, matching the provided schema.
No markdown, no code fences, no text outside JSON.`;

const hypothesisSchema: GbnfJsonObjectSchema = {
    type: "object",
    properties: {
        name: { type: "string" },
        argument: { type: "string" },
        signals: { type: "array", items: { type: "string" } },
        counter_evidence: { type: "array", items: { type: "string" } }
    },
    required: ["name", "argument", "signals", "counter_evidence"]
};

const scoreSchema: GbnfJsonObjectSchema = {
    type: "object",
    properties: {
        explanatory_power: { type: "number" },
        plausibility: { type: "number" },
        falsifiability: { type: "number" },
        reasoning: { type: "string" },
        blind_spot: { type: "string" }
    },
    required: ["explanatory_power", "plausibility", "falsifiability", "reasoning", "blind_spot"]
};

const rankingSchema: GbnfJsonObjectSchema = {
    type: "object",
    properties: {
        ranking: {
            type: "array",
            items: { type: "integer" },
            minItems: 4,
            maxItems: 4
        },
        rationale: { type: "string" }
    },
    required: ["ranking", "rationale"]
};

const analysisSchema: GbnfJsonObjectSchema = {
    type: "object",
    properties: {
        summary: { type: "string" },
        psychological_background: { type: "string" },
        recommendation: { type: "string" },
        open_questions: { type: "array", items: { type: "string" } }
    },
    required: ["summary", "psychological_background", "recommendation", "open_questions"]
};

const llama = await getLlama({ debug });
const model = await llama.loadModel({
    modelPath: path.join(__dirname, "..", "..", "models", "Qwen3-1.7B-Q8_0.gguf")
});
const context = await model.createContext({ contextSize: 8192 });
const session = new LlamaChatSession({
    contextSequence: context.getSequence(),
    systemPrompt
});

async function promptJson<T>(schema: GbnfJsonObjectSchema, userText: string): Promise<T> {
    session.resetChatHistory();
    const grammar = await llama.createGrammarForJsonSchema(schema);
    const raw = await session.prompt(userText, {
        grammar,
        maxTokens: 1200,
        temperature: 0.2
    });
    return JsonParser.parse<T>(raw, { debug, expectObject: true, repairAttempts: true });
}

async function developHypothesis(behavior: string, hypothesisType: string): Promise<Hypothesis> {
    return promptJson<Hypothesis>(
        hypothesisSchema,
        `You are an experienced psychologist. Analyze this behavior strictly through one lens:
"${hypothesisType}".

Behavior:
"${behavior}"

Develop one coherent explanation.
Think only in this direction and ignore other possible explanations.

Return JSON:
{
  "name": "${hypothesisType}",
  "argument": "2-3 sentence psychological explanation",
  "signals": ["Signal that supports it", "Signal 2", "Signal 3"],
  "counter_evidence": ["What weakens this hypothesis 1", "What weakens this hypothesis 2"]
}`
    );
}

async function scoreHypothesis(behavior: string, hypothesis: Hypothesis): Promise<ScoredHypothesis> {
    const scored = await promptJson<ScoreResult>(
        scoreSchema,
        `You are a critical psychologist. Score this hypothesis.

Behavior:
"${behavior}"

Hypothesis argument:
"${hypothesis.argument}"

Supporting signals: ${hypothesis.signals.join(", ")}
Counter evidence: ${hypothesis.counter_evidence.join(", ")}

Scoring criteria:
- explanatory_power (1-10): how much behavior this explains
- plausibility (1-10): how psychologically grounded it is
- falsifiability (1-10): how testable/challengeable it is
Use decimal scores (one decimal place).
Judge this hypothesis on its own merits - do not reuse numbers from an example.

Return JSON:
{
  "explanatory_power": <your score 1-10>,
  "plausibility": <your score 1-10>,
  "falsifiability": <your score 1-10>,
  "reasoning": "why this score",
  "blind_spot": "what this hypothesis fundamentally cannot explain"
}`
    );

    // The weighted total is computed in code - arithmetic is not the LLM's job
    const total =
        0.45 * Number(scored.explanatory_power) +
        0.35 * Number(scored.plausibility) +
        0.20 * Number(scored.falsifiability);

    return {
        hypothesis,
        score: Number(total.toFixed(1)),
        reasoning: scored.reasoning,
        blindSpot: scored.blind_spot,
        details: {
            explanatory_power: Number(scored.explanatory_power),
            plausibility: Number(scored.plausibility),
            falsifiability: Number(scored.falsifiability)
        }
    };
}

function pruneHypotheses(scoredHypotheses: ScoredHypothesis[]): PruneResult {
    const sorted = [...scoredHypotheses].sort((a, b) => b.score - a.score);
    return { winner: sorted[0], discarded: sorted.slice(1), sorted };
}

async function rerankHypotheses(behavior: string, scoredHypotheses: ScoredHypothesis[]): Promise<ScoredHypothesis[]> {
    const indexed = scoredHypotheses.map((s, i) => ({
        idx: i,
        name: s.hypothesis.name,
        argument: s.hypothesis.argument,
        score: s.score
    }));
    const payload = indexed
        .map((x) => `#${x.idx + 1}: ${x.name}\nscore=${x.score}\nargument=${x.argument}`)
        .join("\n\n");

    const ranked = await promptJson<RankingResult>(
        rankingSchema,
        `Rank these hypotheses from strongest to weakest.
You must return a strict ranking with no ties.

Behavior:
"${behavior}"

Hypotheses:
${payload}

Return JSON:
{
  "ranking": [<id of the strongest>, ..., <id of the weakest>],
  "rationale": "short reason"
}`
    );

    // A valid ranking names every hypothesis id (1..n) exactly once
    const order = Array.isArray(ranked.ranking) ? ranked.ranking.map(Number) : [];
    const n = scoredHypotheses.length;
    const valid =
        order.length === n &&
        new Set(order).size === n &&
        order.every((id) => Number.isInteger(id) && id >= 1 && id <= n);
    if (!valid) return scoredHypotheses;

    const base = 8.8;
    const step = 0.7;
    // Build new objects so the raw formula scores stay intact for comparison
    return scoredHypotheses.map((s, idx) => {
        const pos = order.indexOf(idx + 1);
        return { ...s, rawScore: s.score, score: Number((base - pos * step).toFixed(1)) };
    });
}

async function createConclusion(behavior: string, winner: ScoredHypothesis): Promise<AnalysisResult> {
    return promptJson<AnalysisResult>(
        analysisSchema,
        `You are an experienced psychologist writing a case analysis.
Base this analysis only on the strongest hypothesis.

Behavior:
"${behavior}"

Leading hypothesis:
"${winner.hypothesis.name}"

Core argument:
"${winner.hypothesis.argument}"

Strengths:
${winner.hypothesis.signals.join(", ")}

Return JSON:
{
  "summary": "2-3 sentences: most likely motivation",
  "psychological_background": "3-4 sentences: deeper mechanism",
  "recommendation": "2-3 sentences: what could help this person now",
  "open_questions": ["Open question 1", "Open question 2", "Open question 3"]
}`
    );
}


async function runTreeOfThoughtMotivationAnalysis(behavior: string): Promise<ToTResult> {
    console.log("\nTree of Thought: Motivation analysis of a person");
    console.log(`Behavior: "${behavior}"\n`);

    console.log("Phase 1: Branch - develop 4 competing hypotheses");
    const hypotheses: Hypothesis[] = [];
    for (const type of HYPOTHESIS_TYPES) {
        process.stdout.write(`  Developing "${type.split("(")[0].trim()}" ... `);
        const h = await developHypothesis(behavior, type);
        hypotheses.push(h);
        console.log("done");
        console.log(`    Argument: "${h.argument.slice(0, 85)}..."`);
        console.log(`    Signal: ${h.signals[0] ?? "n/a"}`);
    }

    console.log("\nPhase 2: Score - evaluate each hypothesis independently");
    const scored: ScoredHypothesis[] = [];
    for (const h of hypotheses) {
        process.stdout.write(`  Scoring "${h.name.split("(")[0].trim()}" ... `);
        const s = await scoreHypothesis(behavior, h);
        scored.push(s);
        console.log("captured");
    }
    const reranked = await rerankHypotheses(behavior, scored);
    scored.splice(0, scored.length, ...reranked);
    console.log("  Calibrated scores (used for pruning):");
    [...scored]
        .sort((a, b) => b.score - a.score)
        .forEach((s) => {
            const raw = s.rawScore !== undefined ? ` (raw ${s.rawScore})` : "";
            console.log(`    - ${s.hypothesis.name.split("(")[0].trim()}: ${s.score}/10${raw}`);
            console.log(
                `      criteria: explanatory_power=${s.details.explanatory_power.toFixed(1)} | plausibility=${s.details.plausibility.toFixed(1)} | falsifiability=${s.details.falsifiability.toFixed(1)}`
            );
            console.log(`      blind spot: "${s.blindSpot.slice(0, 95)}..."`);
        });

    console.log("\nPhase 3: Prune - keep winner, drop the rest");
    const { winner, discarded } = pruneHypotheses(scored);
    console.log(`  Winner: "${winner.hypothesis.name}" (score: ${winner.score})`);
    discarded.forEach((d) => {
        console.log(`  Discarded: "${d.hypothesis.name}" (score: ${d.score})`);
        console.log(`    Lost perspective: "${d.blindSpot.slice(0, 100)}..."`);
    });

    console.log("\nPhase 4: Conclusion - analyze from winner only");
    const analysis = await createConclusion(behavior, winner);

    console.log("\n" + "=".repeat(64));
    console.log("MOTIVATION ANALYSIS (Tree of Thought)");
    console.log("=".repeat(64));
    console.log(`\nLeading hypothesis: "${winner.hypothesis.name}"`);
    console.log(`\nSummary:\n${analysis.summary}`);
    console.log(`\nPsychological background:\n${analysis.psychological_background}`);
    console.log(`\nRecommendation:\n${analysis.recommendation}`);
    console.log("\nOpen questions (not resolved by this ToT run):");
    (analysis.open_questions || []).forEach((q) => console.log(`  - ${q}`));

    console.log("\n" + "-".repeat(64));
    console.log("WHAT TOT LOST IN THIS RUN");
    console.log("-".repeat(64));
    discarded.forEach((d) => {
        console.log(`\nDiscarded "${d.hypothesis.name.split("(")[0].trim()}" (score: ${d.score})`);
        console.log(`  Argument (unused): "${d.hypothesis.argument.slice(0, 90)}..."`);
        console.log(`  Could have corrected winner via: "${d.blindSpot.slice(0, 90)}..."`);
    });

    writeToTMotivationVisualization(__dirname, {
        scored,
        winnerName: winner.hypothesis.name,
        analysis
    });

    return { behavior, winner, discarded, analysis };
}

await runTreeOfThoughtMotivationAnalysis(BEHAVIOR_INPUT);

session.dispose();
context.dispose();
model.dispose();
llama.dispose();
