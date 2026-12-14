import React, { useState, useRef, useEffect } from 'react';
import { Terminal as TerminalIcon, Trash2 } from 'lucide-react';
import type { Branch, FileItem } from '../types';

interface TerminalPanelProps {
  projectName: string;
  activeBranch: Branch | undefined;
  branches: Branch[];
  files: FileItem[];
  onOpenFile: (fileId: string) => void;
}

interface LogLine {
  id: number;
  kind: 'cmd' | 'out' | 'err';
  text: string;
}

export const TerminalPanel: React.FC<TerminalPanelProps> = ({
  projectName,
  activeBranch,
  branches,
  files,
  onOpenFile,
}) => {
  const [input, setInput] = useState('');
  const [logs, setLogs] = useState<LogLine[]>([
    {
      id: 1,
      kind: 'out',
      text: `Ryu Workspace Shell — Project "${projectName}" (${activeBranch?.name ?? 'main'}). Type "help" for commands.`,
    },
  ]);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const seqRef = useRef(2);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const append = (kind: LogLine['kind'], text: string) => {
    setLogs((prev) => [...prev, { id: seqRef.current++, kind, text }]);
  };

  const executeCommand = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    append('cmd', `$ ${trimmed}`);

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const arg = parts.slice(1).join(' ');

    if (cmd === 'clear') {
      setLogs([]);
      return;
    }

    if (cmd === 'help') {
      append(
        'out',
        [
          'Available workspace commands:',
          '  ls [prefix]       List files and folders on current branch',
          '  cat <path>        Print file contents',
          '  open <path>       Open file in editor',
          '  grep <text>       Search text across active files',
          '  branches          List project branches',
          '  run <file.js>     Execute a JavaScript file in isolated browser sandbox',
          '  clear             Clear terminal output',
        ].join('\n')
      );
      return;
    }

    if (cmd === 'ls') {
      const list = files
        .filter((f) => (!arg ? true : f.path.startsWith(arg)))
        .map((f) => `${f.is_folder ? '[dir] ' : '      '}${f.path}`);
      append('out', list.length > 0 ? list.join('\n') : '(no matching files)');
      return;
    }

    if (cmd === 'cat') {
      const target = files.find((f) => !f.is_folder && f.path === arg);
      if (!target) {
        append('err', `cat: ${arg || '<path>'}: No such file`);
      } else {
        append('out', target.content || '(empty file)');
      }
      return;
    }

    if (cmd === 'open') {
      const target = files.find((f) => !f.is_folder && f.path === arg);
      if (!target) {
        append('err', `open: ${arg}: File not found`);
      } else {
        onOpenFile(target.id);
        append('out', `Opened ${target.path}`);
      }
      return;
    }

    if (cmd === 'grep') {
      if (!arg) {
        append('err', 'Usage: grep <search-text>');
        return;
      }
      const lower = arg.toLowerCase();
      const hits: string[] = [];
      for (const f of files) {
        if (f.is_folder) continue;
        f.content.split('\n').forEach((line, idx) => {
          if (line.toLowerCase().includes(lower)) {
            hits.push(`${f.path}:${idx + 1}: ${line.trim()}`);
          }
        });
      }
      append('out', hits.length > 0 ? hits.slice(0, 40).join('\n') : `No matches for "${arg}"`);
      return;
    }

    if (cmd === 'branches') {
      append(
        'out',
        branches.map((b) => `${b.id === activeBranch?.id ? '* ' : '  '}${b.name}`).join('\n')
      );
      return;
    }

    if (cmd === 'run') {
      const target = files.find((f) => !f.is_folder && f.path === arg);
      if (!target) {
        append('err', `run: ${arg || '<file.js>'}: File not found`);
        return;
      }
      if (!['javascript'].includes(target.language)) {
        append(
          'err',
          `Browser sandbox supports JavaScript files (.js/.mjs). Selected file language is "${target.language}".`
        );
        return;
      }

      const captured: string[] = [];
      const sandboxConsole = {
        log: (...args: unknown[]) => captured.push(args.map((a) => (typeof a === 'object' ? JSON.stringify(a) : String(a))).join(' ')),
        warn: (...args: unknown[]) => captured.push('[warn] ' + args.map(String).join(' ')),
        error: (...args: unknown[]) => captured.push('[error] ' + args.map(String).join(' ')),
      };

      try {
        // Strip top-level export keywords so module snippets execute cleanly in sandbox
        const runnable = target.content.replace(/^\s*export\s+(default\s+)?/gm, '');
        // eslint-disable-next-line no-new-func
        const fn = new Function('console', runnable);
        const ret = fn(sandboxConsole);
        if (ret !== undefined) {
          captured.push(`=> ${typeof ret === 'object' ? JSON.stringify(ret) : String(ret)}`);
        }
        append('out', captured.length > 0 ? captured.join('\n') : '(executed with no console output)');
      } catch (err) {
        append('err', err instanceof Error ? `${err.name}: ${err.message}` : String(err));
      }
      return;
    }

    append('err', `Unknown command: ${cmd}. Type "help" for available commands.`);
  };

  return (
    <div className="h-full flex flex-col bg-slate-950 text-slate-200 border-t border-slate-200 dark:border-slate-800 font-mono text-xs">
      <div className="px-3 py-1.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
        <div className="flex items-center gap-2 text-slate-300 font-sans font-medium">
          <TerminalIcon className="w-3.5 h-3.5 text-sky-400" />
          <span>Workspace Terminal</span>
        </div>
        <button
          type="button"
          onClick={() => setLogs([])}
          className="text-slate-400 hover:text-white inline-flex items-center gap-1"
          title="Clear terminal"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Clear</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
        {logs.map((line) => (
          <pre
            key={line.id}
            className={`whitespace-pre-wrap break-words ${
              line.kind === 'cmd'
                ? 'text-sky-400'
                : line.kind === 'err'
                ? 'text-rose-400'
                : 'text-slate-300'
            }`}
          >
            {line.text}
          </pre>
        ))}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          executeCommand(input);
          setInput('');
        }}
        className="px-3 py-2 border-t border-slate-800 flex items-center gap-2 bg-slate-900/60"
      >
        <span className="text-sky-400 shrink-0">{activeBranch?.name ?? 'main'} $</span>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="ls, cat README.md, grep ..., run src/index.js, help"
          className="flex-1 bg-transparent focus:outline-none text-slate-100 placeholder:text-slate-500"
        />
      </form>
    </div>
  );
};
