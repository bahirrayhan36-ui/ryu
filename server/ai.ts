import { GoogleGenAI, Type } from '@google/genai';

export type AssistantAction =
  | 'explain'
  | 'find_bugs'
  | 'improve'
  | 'generate_docs'
  | 'explain_changes'
  | 'detect_duplicates'
  | 'performance'
  | 'summarize_activity'
  | 'onboard'
  | 'suggest_tests';

export interface AssistantResponse {
  summary: string;
  analysis: string;
  proposedCode?: string;
}

export async function runRyuAssistant(params: {
  action: AssistantAction;
  customPrompt?: string;
  projectName: string;
  projectDescription: string;
  activeFilePath?: string;
  activeFileContent?: string;
  projectFilesSummary: Array<{ path: string; language: string; snippet: string }>;
  recentActivity: Array<{ actor: string; summary: string; createdAt: string }>;
}): Promise<AssistantResponse> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const actionInstructions: Record<AssistantAction, string> = {
    explain: 'Explain what the active file does clearly, including inputs, outputs, and key control flow.',
    find_bugs: 'Identify potential bugs, edge cases, race conditions, or security risks in the active file, and optionally propose a fixed version.',
    improve: 'Suggest maintainability and readability improvements for the active file and provide proposedCode if a concrete rewrite helps.',
    generate_docs: 'Generate clear documentation or JSDoc/docstrings for the active file.',
    explain_changes: 'Explain the recent project changes based on the recorded contributor activity.',
    detect_duplicates: 'Inspect the project file summaries and identify duplicated logic or consolidation opportunities.',
    performance: 'Identify performance bottlenecks or redundant allocations/queries and propose optimizations.',
    summarize_activity: 'Summarize recent contributor activity across the project concisely.',
    onboard: 'Provide a clear onboarding walkthrough of this project structure so a new collaborator can start contributing quickly.',
    suggest_tests: 'Suggest concrete unit/integration test cases for the active file and provide starter test code in proposedCode.',
  };

  const contextBlock = [
    `Project: ${params.projectName}`,
    params.projectDescription ? `Description: ${params.projectDescription}` : '',
    params.activeFilePath ? `Active File: ${params.activeFilePath}` : 'No active file selected',
    params.activeFileContent !== undefined
      ? `Active File Content:\n\`\`\`\n${params.activeFileContent.slice(0, 12000)}\n\`\`\``
      : '',
    `Project Files (${params.projectFilesSummary.length}):\n${params.projectFilesSummary
      .slice(0, 25)
      .map((f) => `- ${f.path} (${f.language})\n${f.snippet}`)
      .join('\n')}`,
    `Recent Activity:\n${params.recentActivity
      .slice(0, 20)
      .map((a) => `- [${a.createdAt}] ${a.actor}: ${a.summary}`)
      .join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const prompt = `${actionInstructions[params.action]}${
    params.customPrompt ? `\n\nAdditional user request: ${params.customPrompt}` : ''
  }\n\n${contextBlock}`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      systemInstruction:
        'You are the Ryu workspace engineering assistant. Be concise, accurate, and grounded strictly in the provided code and activity. Only populate proposedCode when proposing a complete, valid replacement for the active file (never invent unrelated files).',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          summary: { type: Type.STRING, description: 'One-sentence headline summary.' },
          analysis: { type: Type.STRING, description: 'Detailed Markdown analysis.' },
          proposedCode: {
            type: Type.STRING,
            description: 'Optional complete replacement code for the active file, only when suggesting direct edits or tests.',
          },
        },
        required: ['summary', 'analysis'],
      },
    },
  });

  const raw = (response.text ?? '{}').trim();
  const parsed = JSON.parse(raw) as AssistantResponse;
  return {
    summary: parsed.summary || 'Analysis ready',
    analysis: parsed.analysis || 'No details returned.',
    proposedCode: parsed.proposedCode && parsed.proposedCode.trim() ? parsed.proposedCode : undefined,
  };
}
