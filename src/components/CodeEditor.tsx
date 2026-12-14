import React, { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
  highlightActiveLine,
} from '@codemirror/view';
import { EditorState, Compartment } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { search, searchKeymap, openSearchPanel } from '@codemirror/search';
import {
  bracketMatching,
  indentOnInput,
  foldGutter,
  foldKeymap,
  defaultHighlightStyle,
  syntaxHighlighting,
} from '@codemirror/language';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { oneDark } from '@codemirror/theme-one-dark';
import { RyuYjsProvider, type YjsSyncStatus } from '../lib/yjsProvider';
import type { OnlinePresence, User } from '../types';

export interface EditorDiagnostic {
  line: number;
  severity: 'error' | 'warning';
  message: string;
}

export interface CodeEditorHandle {
  openFind: () => void;
  formatCode: () => void;
  setContent: (nextText: string) => void;
}

interface AwarenessPeer {
  clientId: number;
  userId?: string;
  name: string;
  color: string;
  hasSelection: boolean;
}

interface CodeEditorProps {
  fileId: string;
  language: string;
  value: string;
  theme: 'dark' | 'light';
  readOnly: boolean;
  remotePresence: OnlinePresence[];
  collab?: {
    projectId: string;
    branchId: string;
    user: User;
    canEdit: boolean;
    onSyncStatusChange?: (status: YjsSyncStatus) => void;
  };
  onChange: (nextValue: string) => void;
  onCursorChange: (line: number, ch: number) => void;
  onDiagnosticsChange: (diagnostics: EditorDiagnostic[]) => void;
  editorRefOut?: React.MutableRefObject<CodeEditorHandle | null>;
}

function getLanguageExtension(lang: string) {
  switch (lang) {
    case 'typescript':
      return javascript({ jsx: true, typescript: true });
    case 'javascript':
      return javascript({ jsx: true });
    case 'python':
      return python();
    case 'html':
      return html();
    case 'css':
      return css();
    case 'json':
      return json();
    case 'markdown':
      return markdown();
    default:
      return [];
  }
}

export function formatSourceCode(code: string, language: string): string {
  if (language === 'json') {
    try {
      return JSON.stringify(JSON.parse(code), null, 2) + '\n';
    } catch {
      return code;
    }
  }
  const lines = code
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''));
  let indent = 0;
  const formatted: string[] = [];
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      formatted.push('');
      continue;
    }
    if (language === 'javascript' || language === 'typescript' || language === 'css') {
      if (trimmed.startsWith('}') || trimmed.startsWith(']') || trimmed.startsWith(')')) {
        indent = Math.max(0, indent - 1);
      }
      formatted.push(`${'  '.repeat(indent)}${trimmed}`);
      if (trimmed.endsWith('{') || trimmed.endsWith('[') || trimmed.endsWith('(')) {
        indent += 1;
      }
    } else {
      formatted.push(raw);
    }
  }
  return formatted.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function runBasicLinter(docText: string, language: string, doc: EditorState['doc']): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  if (language === 'json') {
    try {
      JSON.parse(docText);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON syntax';
      diagnostics.push({
        from: 0,
        to: Math.min(doc.length, 1),
        severity: 'error',
        message: msg,
      });
    }
  } else if (language === 'javascript') {
    try {
      const sanitized = docText
        .replace(/^\s*import\s+[\s\S]*?;?\s*$/gm, '')
        .replace(/^\s*export\s+(default\s+)?/gm, '');
      // eslint-disable-next-line no-new-func
      new Function(sanitized);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Syntax error';
      diagnostics.push({
        from: 0,
        to: Math.min(doc.length, 1),
        severity: 'error',
        message: msg,
      });
    }
  }
  return diagnostics;
}

const lightEditorTheme = EditorView.theme(
  {
    '&': { backgroundColor: '#ffffff', color: '#0f172a' },
    '.cm-gutters': { backgroundColor: '#f8fafc', color: '#64748b', borderRight: '1px solid #e2e8f0' },
    '.cm-activeLine': { backgroundColor: '#f1f5f9' },
    '.cm-activeLineGutter': { backgroundColor: '#e2e8f0' },
  },
  { dark: false }
);

const yjsCursorTheme = EditorView.theme({
  '.cm-ySelectionInfo': {
    fontFamily: 'ui-sans-serif, system-ui, sans-serif',
    fontSize: '11px',
    fontWeight: '600',
    padding: '1px 5px',
    borderRadius: '3px',
    opacity: '0.95',
    zIndex: '20',
  },
  '.cm-ySelectionCaret': {
    borderLeftWidth: '2px',
  },
});

export const CodeEditor: React.FC<CodeEditorProps> = ({
  fileId,
  language,
  value,
  theme,
  readOnly,
  remotePresence,
  collab,
  onChange,
  onCursorChange,
  onDiagnosticsChange,
  editorRefOut,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompRef = useRef(new Compartment());
  const langCompRef = useRef(new Compartment());
  const readOnlyCompRef = useRef(new Compartment());
  const isExternalSyncRef = useRef(false);

  const [yjsSynced, setYjsSynced] = useState(!collab);
  const [yjsStatus, setYjsStatus] = useState<YjsSyncStatus>(collab ? 'connecting' : 'synced');
  const [awarenessPeers, setAwarenessPeers] = useState<AwarenessPeer[]>([]);

  const callbacksRef = useRef({
    onChange,
    onCursorChange,
    onDiagnosticsChange,
    language,
    onSyncStatusChange: collab?.onSyncStatusChange,
  });
  callbacksRef.current = {
    onChange,
    onCursorChange,
    onDiagnosticsChange,
    language,
    onSyncStatusChange: collab?.onSyncStatusChange,
  };

  useEffect(() => {
    if (!containerRef.current) return;

    let destroyed = false;
    let ydoc: Y.Doc | null = null;
    let provider: RyuYjsProvider | null = null;
    let undoManager: Y.UndoManager | null = null;
    let observerCleanup: (() => void) | null = null;

    const mountEditor = (initialDocText: string, collabExtensions: unknown[] = []) => {
      if (destroyed || !containerRef.current) return;

      const lintExtension = linter((view) => {
        const text = view.state.doc.toString();
        const diags = runBasicLinter(text, callbacksRef.current.language, view.state.doc);
        callbacksRef.current.onDiagnosticsChange(
          diags.map((d) => ({
            line: view.state.doc.lineAt(d.from).number,
            severity: d.severity === 'error' ? 'error' : 'warning',
            message: d.message,
          }))
        );
        return diags;
      });

      const baseKeymap = collab
        ? [...yUndoManagerKeymap, ...defaultKeymap, ...searchKeymap, ...foldKeymap, indentWithTab]
        : [...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab];

      const state = EditorState.create({
        doc: initialDocText,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          ...(collab ? [] : [history()]),
          foldGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          bracketMatching(),
          rectangularSelection(),
          crosshairCursor(),
          highlightActiveLine(),
          lintGutter(),
          lintExtension,
          search({ top: true }),
          yjsCursorTheme,
          ...(collabExtensions as []),
          keymap.of(baseKeymap),
          themeCompRef.current.of(theme === 'dark' ? oneDark : lightEditorTheme),
          langCompRef.current.of(getLanguageExtension(language)),
          readOnlyCompRef.current.of(EditorState.readOnly.of(readOnly)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !isExternalSyncRef.current && !collab) {
              callbacksRef.current.onChange(update.state.doc.toString());
            }
            if (update.selectionSet) {
              const head = update.state.selection.main.head;
              const line = update.state.doc.lineAt(head);
              callbacksRef.current.onCursorChange(line.number, head - line.from + 1);
            }
          }),
        ],
      });

      const view = new EditorView({
        state,
        parent: containerRef.current,
      });
      viewRef.current = view;

      if (editorRefOut) {
        editorRefOut.current = {
          openFind: () => openSearchPanel(view),
          formatCode: () => {
            const current = view.state.doc.toString();
            const formatted = formatSourceCode(current, callbacksRef.current.language);
            if (formatted !== current) {
              view.dispatch({
                changes: { from: 0, to: current.length, insert: formatted },
              });
            }
          },
          setContent: (nextText: string) => {
            const current = view.state.doc.toString();
            if (nextText !== current) {
              view.dispatch({
                changes: { from: 0, to: current.length, insert: nextText },
              });
            }
          },
        };
      }
    };

    if (collab) {
      setYjsSynced(false);
      setYjsStatus('connecting');
      setAwarenessPeers([]);

      ydoc = new Y.Doc();
      const ytext = ydoc.getText('content');
      undoManager = new Y.UndoManager(ytext);

      provider = new RyuYjsProvider({
        projectId: collab.projectId,
        branchId: collab.branchId,
        fileId,
        doc: ydoc,
        user: {
          id: collab.user.id,
          displayName: collab.user.displayName,
          avatarColor: collab.user.avatarColor,
        },
        canEdit: collab.canEdit,
        onStatusChange: (status) => {
          if (destroyed) return;
          setYjsStatus(status);
          callbacksRef.current.onSyncStatusChange?.(status);
        },
        onSynced: () => {
          if (destroyed || !provider || !ydoc || !undoManager) return;
          setYjsSynced(true);
          if (!viewRef.current) {
            const currentText = ytext.toString();
            callbacksRef.current.onChange(currentText);
            mountEditor(currentText, [yCollab(ytext, provider.awareness, { undoManager })]);
          }
        },
      });

      const onYTextChange = () => {
        if (!destroyed) {
          callbacksRef.current.onChange(ytext.toString());
        }
      };
      ytext.observe(onYTextChange);

      const updatePeers = () => {
        if (destroyed || !provider || !ydoc) return;
        const peers: AwarenessPeer[] = [];
        for (const [cId, st] of provider.awareness.getStates().entries()) {
          if (cId === ydoc.clientID) continue;
          const u = (st as { user?: { id?: string; name?: string; color?: string }; cursor?: unknown })?.user;
          if (!u?.name) continue;
          peers.push({
            clientId: cId,
            userId: u.id,
            name: u.name,
            color: u.color ?? '#0EA5E9',
            hasSelection: Boolean((st as { cursor?: unknown }).cursor),
          });
        }
        setAwarenessPeers(peers);
      };
      provider.awareness.on('change', updatePeers);

      observerCleanup = () => {
        ytext.unobserve(onYTextChange);
        provider?.awareness.off('change', updatePeers);
      };
    } else {
      setYjsSynced(true);
      setYjsStatus('synced');
      mountEditor(value);
    }

    return () => {
      destroyed = true;
      observerCleanup?.();
      if (viewRef.current) {
        viewRef.current.destroy();
        viewRef.current = null;
      }
      if (editorRefOut) editorRefOut.current = null;
      undoManager?.destroy();
      provider?.destroy();
      ydoc?.destroy();
    };
  }, [fileId, collab?.projectId, collab?.branchId, collab?.canEdit]);

  // Static / Read-Only mode external value sync (e.g., Historical Replay Editor)
  useEffect(() => {
    if (collab) return;
    const view = viewRef.current;
    if (!view) return;
    const currentText = view.state.doc.toString();
    if (currentText !== value) {
      isExternalSyncRef.current = true;
      const head = Math.min(view.state.selection.main.head, value.length);
      view.dispatch({
        changes: { from: 0, to: currentText.length, insert: value },
        selection: { anchor: head },
      });
      isExternalSyncRef.current = false;
    }
  }, [value, collab]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        themeCompRef.current.reconfigure(theme === 'dark' ? oneDark : lightEditorTheme),
        langCompRef.current.reconfigure(getLanguageExtension(language)),
        readOnlyCompRef.current.reconfigure(EditorState.readOnly.of(readOnly)),
      ],
    });
  }, [theme, language, readOnly]);

  const activeInThisFile = remotePresence.filter((p) => p.activeFileId === fileId);

  return (
    <div className="relative flex-1 flex flex-col min-h-0 overflow-hidden">
      {(activeInThisFile.length > 0 || awarenessPeers.length > 0 || (collab && yjsStatus !== 'synced')) && (
        <div className="px-3 py-1 bg-slate-100 dark:bg-[#0F141F] border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-xs overflow-x-auto">
          <div className="flex items-center gap-3 overflow-x-auto">
            {(awarenessPeers.length > 0 || activeInThisFile.length > 0) && (
              <>
                <span className="text-slate-500 dark:text-slate-400 shrink-0">Active in file:</span>
                {awarenessPeers.map((peer) => {
                  const presence = activeInThisFile.find((p) => p.user.id === peer.userId);
                  return (
                    <span key={`aw-${peer.clientId}`} className="inline-flex items-center gap-1.5 shrink-0 font-mono">
                      <span
                        className="w-2 h-2 rounded-full inline-block"
                        style={{ backgroundColor: peer.color }}
                      />
                      <span className="text-slate-700 dark:text-slate-200">{peer.name}</span>
                      {presence?.cursor && (
                        <span className="text-slate-400 tabular-nums">
                          Ln {presence.cursor.line}:{presence.cursor.ch}
                        </span>
                      )}
                      {presence?.status === 'idle' && (
                        <span className="text-amber-500">(idle)</span>
                      )}
                    </span>
                  );
                })}
                {activeInThisFile
                  .filter((p) => !awarenessPeers.some((a) => a.userId === p.user.id))
                  .map((p) => (
                    <span key={p.clientId} className="inline-flex items-center gap-1.5 shrink-0 font-mono">
                      <span
                        className="w-2 h-2 rounded-full inline-block"
                        style={{ backgroundColor: p.user.avatarColor }}
                      />
                      <span className="text-slate-700 dark:text-slate-200">{p.user.displayName}</span>
                      {p.cursor && (
                        <span className="text-slate-400 tabular-nums">
                          Ln {p.cursor.line}:{p.cursor.ch}
                        </span>
                      )}
                      {p.status === 'idle' && <span className="text-amber-500">(idle)</span>}
                    </span>
                  ))}
              </>
            )}
          </div>
          {collab && yjsStatus !== 'synced' && (
            <span className="text-amber-500 font-medium shrink-0">
              {yjsStatus === 'connecting' ? 'Syncing CRDT...' : 'Reconnecting CRDT...'}
            </span>
          )}
        </div>
      )}
      {!yjsSynced && (
        <div className="p-4 text-xs text-slate-500 dark:text-slate-400 font-mono">
          Synchronizing collaborative document state...
        </div>
      )}
      <div
        ref={containerRef}
        className={`flex-1 min-h-0 overflow-hidden ${!yjsSynced ? 'hidden' : ''}`}
      />
    </div>
  );
};
