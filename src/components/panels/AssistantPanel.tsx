import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bot, Send, Check } from 'lucide-react';
import { apiRequest } from '../../lib/api';

interface AssistantPanelProps {
  projectId: string;
  branchId: string;
  activeFileId: string | null;
  activeFilePath: string | null;
  canEdit: boolean;
  onApplyProposedCode: (code: string) => void;
}

interface AssistantResult {
  summary: string;
  analysis: string;
  proposedCode?: string;
}

const QUICK_ACTIONS = [
  { id: 'explain', label: 'Explain File' },
  { id: 'find_bugs', label: 'Find Bugs' },
  { id: 'improve', label: 'Suggest Improvements' },
  { id: 'generate_docs', label: 'Generate Docs' },
  { id: 'suggest_tests', label: 'Suggest Tests' },
  { id: 'performance', label: 'Performance' },
  { id: 'detect_duplicates', label: 'Detect Duplicates' },
  { id: 'summarize_activity', label: 'Summarize Activity' },
  { id: 'onboard', label: 'Onboard Me' },
] as const;

export const AssistantPanel: React.FC<AssistantPanelProps> = ({
  projectId,
  branchId,
  activeFileId,
  activeFilePath,
  canEdit,
  onApplyProposedCode,
}) => {
  const [customPrompt, setCustomPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AssistantResult | null>(null);
  const [applied, setApplied] = useState(false);

  const runAction = async (action: string, promptText?: string) => {
    setLoading(true);
    setError(null);
    setApplied(false);
    try {
      const res = await apiRequest<AssistantResult>(`/api/projects/${projectId}/ai/assist`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          branchId,
          fileId: activeFileId,
          customPrompt: promptText,
        }),
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Assistant request failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold">
          <Bot className="w-3.5 h-3.5 text-sky-500" />
          <span>Development Assistant</span>
        </div>
        {activeFilePath && (
          <span className="text-[11px] font-mono text-slate-400 truncate max-w-[140px]">
            {activeFilePath}
          </span>
        )}
      </div>

      <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap gap-1.5">
        {QUICK_ACTIONS.map((a) => (
          <button
            key={a.id}
            type="button"
            disabled={loading}
            onClick={() => runAction(a.id)}
            className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-medium whitespace-nowrap"
          >
            {a.label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {loading && (
          <div className="text-xs text-slate-500">Analyzing workspace context...</div>
        )}

        {error && (
          <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-600 dark:text-red-300">
            {error}
          </div>
        )}

        {!loading && !error && !result && (
          <p className="text-xs text-slate-500 leading-relaxed">
            Ask a question or pick an analysis action above. Proposed edits are always shown for your explicit approval before modifying any file.
          </p>
        )}

        {result && (
          <div className="space-y-3">
            <div className="text-xs font-semibold text-slate-900 dark:text-white">
              {result.summary}
            </div>
            <div className="prose prose-sm dark:prose-invert max-w-none text-xs leading-relaxed text-slate-700 dark:text-slate-300">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{result.analysis}</ReactMarkdown>
            </div>
            {result.proposedCode && (
              <div className="border border-sky-500/40 rounded-lg overflow-hidden">
                <div className="px-2.5 py-1.5 bg-sky-500/10 flex items-center justify-between text-xs">
                  <span className="font-medium text-sky-600 dark:text-sky-400">
                    Proposed File Update
                  </span>
                  {canEdit && activeFileId && (
                    <button
                      type="button"
                      onClick={() => {
                        onApplyProposedCode(result.proposedCode!);
                        setApplied(true);
                      }}
                      className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-medium inline-flex items-center gap-1"
                    >
                      <Check className="w-3 h-3" />
                      <span>{applied ? 'Applied to Editor' : 'Approve & Apply'}</span>
                    </button>
                  )}
                </div>
                <pre className="p-2.5 text-[11px] font-mono bg-slate-50 dark:bg-[#0B0F17] overflow-auto max-h-60">
                  {result.proposedCode}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!customPrompt.trim()) return;
          runAction('improve', customPrompt.trim());
          setCustomPrompt('');
        }}
        className="p-2.5 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2"
      >
        <input
          type="text"
          value={customPrompt}
          onChange={(e) => setCustomPrompt(e.target.value)}
          placeholder="Ask about active file or project..."
          className="flex-1 px-2.5 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
        />
        <button
          type="submit"
          disabled={loading || !customPrompt.trim()}
          className="p-1.5 rounded-md bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white"
          title="Send"
        >
          <Send className="w-3.5 h-3.5" />
        </button>
      </form>
    </div>
  );
};
