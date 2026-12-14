import {LlamaText} from "node-llama-cpp";
import type {
    ChatHistoryItem,
    ChatModelFunctions,
    LlamaChatSession,
    LlamaModel
} from "node-llama-cpp";
import path from "path";
import fs from "fs/promises";

/**
 * Output types for debugging
 */
const OutputTypes = {
    EXACT_PROMPT: 'exactPrompt',
    CONTEXT_STATE: 'contextState',
    STRUCTURED: 'structured'
} as const;

export type OutputType = typeof OutputTypes[keyof typeof OutputTypes];

export interface PromptDebuggerOptions {
    outputDir?: string;
    filename?: string;
    includeTimestamp?: boolean;
    appendMode?: boolean;
    outputTypes?: OutputType | OutputType[];
}

export interface ExactPromptParams {
    session: LlamaChatSession;
    prompt: string;
    systemPrompt?: string;
    functions?: ChatModelFunctions;
}

export interface ContextStateParams {
    session: LlamaChatSession;
    model: LlamaModel;
}

/** Everything any output type may need; each capture reads only its own part. */
export type DebugParams = Partial<ExactPromptParams> & Partial<ContextStateParams>;

export interface CapturedData {
    timestamp: string;
    exactPrompt?: string;
    prompt?: string;
    systemPrompt?: string;
    functions?: string[];
    contextState?: string;
    contextTokenCount?: number;
    structured?: LlamaText;
    structuredTokenCount?: number;
    tokenCount?: number;
}

function requireParam<T>(value: T | undefined, name: string): T {
    if (value === undefined) {
        throw new Error(`PromptDebugger: missing parameter "${name}"`);
    }
    return value;
}

/**
 * Helper class for debugging and logging LLM prompts
 */
export class PromptDebugger {
    outputDir: string;
    filename: string;
    includeTimestamp: boolean;
    appendMode: boolean;
    outputTypes: OutputType[];

    constructor(options: PromptDebuggerOptions = {}) {
        this.outputDir = options.outputDir || './';
        this.filename = options.filename ?? 'prompt_debug.txt';
        this.includeTimestamp = options.includeTimestamp ?? false;
        this.appendMode = options.appendMode ?? false;
        // Configure which outputs to include, always as an array
        const outputTypes = options.outputTypes || [OutputTypes.EXACT_PROMPT];
        this.outputTypes = Array.isArray(outputTypes) ? outputTypes : [outputTypes];
    }

    /**
     * Captures only the exact prompt (user input + system + functions)
     * @param params.session - The chat session
     * @param params.prompt - The user prompt
     * @param params.systemPrompt - System prompt (optional)
     * @param params.functions - Available functions (optional)
     * @returns The exact prompt data
     */
    captureExactPrompt(params: DebugParams): CapturedData {
        const session = requireParam(params.session, 'session');
        const prompt = requireParam(params.prompt, 'prompt');
        const { systemPrompt, functions } = params;

        const chatWrapper = session.chatWrapper;

        // Build minimal history for exact prompt
        const history: ChatHistoryItem[] = [{ type: 'user', text: prompt }];

        if (systemPrompt) {
            history.unshift({ type: 'system', text: systemPrompt });
        }

        // Generate the context state with just the current prompt
        const state = chatWrapper.generateContextState({
            chatHistory: history,
            availableFunctions: functions
        });

        const formattedPrompt = state.contextText.toString();

        return {
            exactPrompt: formattedPrompt,
            timestamp: new Date().toISOString(),
            prompt,
            systemPrompt,
            functions: functions ? Object.keys(functions) : []
        };
    }

    /**
     * Captures the full context state (includes assistant responses)
     * @param params.session - The chat session
     * @param params.model - The loaded model
     * @returns The context state data
     */
    captureContextState(params: DebugParams): CapturedData {
        const session = requireParam(params.session, 'session');
        const model = requireParam(params.model, 'model');

        // Get the actual context from the session after responses
        const contextState = model.detokenize(session.sequence.contextTokens, true);

        return {
            contextState,
            timestamp: new Date().toISOString(),
            tokenCount: session.sequence.contextTokens.length
        };
    }

    /**
     * Captures the structured token representation
     * @param params.session - The chat session
     * @param params.model - The loaded model
     * @returns The structured token data
     */
    captureStructured(params: DebugParams): CapturedData {
        const session = requireParam(params.session, 'session');
        const model = requireParam(params.model, 'model');

        const structured = LlamaText.fromTokens(model.tokenizer, session.sequence.contextTokens);

        return {
            structured,
            timestamp: new Date().toISOString(),
            tokenCount: session.sequence.contextTokens.length
        };
    }

    /**
     * Captures all configured output types
     * @param params - Contains all possible parameters
     * @returns Combined captured data based on configuration
     */
    captureAll(params: DebugParams): CapturedData {
        const result: CapturedData = {
            timestamp: new Date().toISOString()
        };

        if (this.outputTypes.includes(OutputTypes.EXACT_PROMPT)) {
            const exactData = this.captureExactPrompt(params);
            result.exactPrompt = exactData.exactPrompt;
            result.prompt = exactData.prompt;
            result.systemPrompt = exactData.systemPrompt;
            result.functions = exactData.functions;
        }

        if (this.outputTypes.includes(OutputTypes.CONTEXT_STATE)) {
            const contextData = this.captureContextState(params);
            result.contextState = contextData.contextState;
            result.contextTokenCount = contextData.tokenCount;
        }

        if (this.outputTypes.includes(OutputTypes.STRUCTURED)) {
            const structuredData = this.captureStructured(params);
            result.structured = structuredData.structured;
            result.structuredTokenCount = structuredData.tokenCount;
        }

        return result;
    }

    /**
     * Formats the captured data based on configuration
     * @param capturedData - Data from capture methods
     * @returns Formatted output
     */
    formatOutput(capturedData: CapturedData): string {
        let output = `\n========== PROMPT DEBUG OUTPUT ==========\n`;
        output += `Timestamp: ${capturedData.timestamp}\n`;

        if (capturedData.prompt) {
            output += `Original Prompt: ${capturedData.prompt}\n`;
        }

        if (capturedData.systemPrompt) {
            output += `System Prompt: ${capturedData.systemPrompt.substring(0, 50)}...\n`;
        }

        if (capturedData.functions && capturedData.functions.length > 0) {
            output += `Functions: ${capturedData.functions.join(', ')}\n`;
        }

        if (capturedData.exactPrompt) {
            output += `\n=== EXACT PROMPT ===\n`;
            output += capturedData.exactPrompt;
            output += `\n`;
        }

        if (capturedData.contextState) {
            output += `Token Count: ${capturedData.contextTokenCount || 'N/A'}\n`;

            output += `\n=== CONTEXT STATE ===\n`;
            output += capturedData.contextState;
            output += `\n`;
        }

        if (capturedData.structured) {
            output += `\n=== STRUCTURED ===\n`;
            output += `Token Count: ${capturedData.structuredTokenCount || 'N/A'}\n`;
            output += JSON.stringify(capturedData.structured, null, 2);
            output += `\n`;
        }

        output += `==========================================\n`;
        return output;
    }

    /**
     * Saves data to file
     * @param capturedData - Data to save
     * @param customFilename - Optional custom filename
     */
    async saveToFile(capturedData: CapturedData, customFilename: string | null = null): Promise<string> {
        const content = this.formatOutput(capturedData);

        let filename = customFilename || this.filename;

        if (this.includeTimestamp) {
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            const ext = path.extname(filename);
            const base = path.basename(filename, ext);
            filename = `${base}_${timestamp}${ext}`;
        }

        const filepath = path.join(this.outputDir, filename);

        if (this.appendMode) {
            await fs.appendFile(filepath, content, 'utf8');
        } else {
            await fs.writeFile(filepath, content, 'utf8');
        }

        console.log(`Prompt debug output written to ${filepath}`);
        return filepath;
    }

    /**
     * Debug exact prompt only - minimal params needed
     * @param params - session, prompt, systemPrompt (optional), functions (optional)
     * @param customFilename
     */
    async debugExactPrompt(params: ExactPromptParams, customFilename: string | null = null) {
        const oldOutputTypes = this.outputTypes;
        this.outputTypes = [OutputTypes.EXACT_PROMPT];
        const capturedData = this.captureAll(params);
        const filepath = await this.saveToFile(capturedData, customFilename);
        this.outputTypes = oldOutputTypes;
        return { capturedData, filepath };
    }

    /**
     * Debug context state only - needs session and model
     * @param params - session, model
     * @param customFilename
     */
    async debugContextState(params: ContextStateParams, customFilename: string | null = null) {
        const oldOutputTypes = this.outputTypes;
        this.outputTypes = [OutputTypes.CONTEXT_STATE];
        const capturedData = this.captureAll(params);
        const filepath = await this.saveToFile(capturedData, customFilename);
        this.outputTypes = oldOutputTypes;
        return { capturedData, filepath };
    }

    /**
     * Debug structured only - needs session and model
     * @param params - session, model
     * @param customFilename
     */
    async debugStructured(params: ContextStateParams, customFilename: string | null = null) {
        const oldOutputTypes = this.outputTypes;
        this.outputTypes = [OutputTypes.STRUCTURED];
        const capturedData = this.captureAll(params);
        const filepath = await this.saveToFile(capturedData, customFilename);
        this.outputTypes = oldOutputTypes;
        return { capturedData, filepath };
    }

    /**
     * Debug with configured output types
     * @param params - All parameters (session, model, prompt, etc.)
     */
    async debug(params: DebugParams) {
        const capturedData = this.captureAll(params);
        //const filepath = await this.saveToFile(capturedData, customFilename);
        return { capturedData };
    }

    /**
     * Log to console only
     * @param params - Parameters based on configured output types
     */
    logToConsole(params: DebugParams): CapturedData {
        const capturedData = this.captureAll(params);
        console.log(this.formatOutput(capturedData));
        return capturedData;
    }

    /**
     * Log exact prompt to console
     */
    logExactPrompt(params: ExactPromptParams): CapturedData {
        const capturedData = this.captureExactPrompt(params);
        console.log(this.formatOutput(capturedData));
        return capturedData;
    }

    /**
     * Log context state to console
     */
    logContextState(params: ContextStateParams): CapturedData {
        const capturedData = this.captureContextState(params);
        console.log(this.formatOutput(capturedData));
        return capturedData;
    }

    /**
     * Log structured to console
     */
    logStructured(params: ContextStateParams): CapturedData {
        const capturedData = this.captureStructured(params);
        console.log(this.formatOutput(capturedData));
        return capturedData;
    }
}

/**
 * Quick function to debug exact prompt only
 */
export async function debugExactPrompt(params: DebugParams, options: PromptDebuggerOptions = {}) {
    const promptDebugger = new PromptDebugger({
        ...options,
        outputTypes: [OutputTypes.EXACT_PROMPT]
    });
    return await promptDebugger.debug(params);
}

/**
 * Quick function to debug context state only
 */
export async function debugContextState(params: DebugParams, options: PromptDebuggerOptions = {}) {
    const promptDebugger = new PromptDebugger({
        ...options,
        outputTypes: [OutputTypes.CONTEXT_STATE]
    });
    return await promptDebugger.debug(params);
}

/**
 * Quick function to debug structured only
 */
export async function debugStructured(params: DebugParams, options: PromptDebuggerOptions = {}) {
    const promptDebugger = new PromptDebugger({
        ...options,
        outputTypes: [OutputTypes.STRUCTURED]
    });
    return await promptDebugger.debug(params);
}

/**
 * Quick function to debug all outputs
 */
export async function debugAll(params: DebugParams, options: PromptDebuggerOptions = {}) {
    const promptDebugger = new PromptDebugger({
        ...options,
        outputTypes: [OutputTypes.EXACT_PROMPT, OutputTypes.CONTEXT_STATE, OutputTypes.STRUCTURED]
    });
    return await promptDebugger.debug(params);
}