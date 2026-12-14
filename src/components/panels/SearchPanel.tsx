import React, { useState } from 'react';
import { Search } from 'lucide-react';
import { apiRequest } from '../../lib/api';

interface SearchPanelProps {
  projectId: string;
  branchId: string;
  onOpenFile: (fileId: string) => void;
}

interface SearchMatch {
  fileId: string;
  path: string;
  line: number;
  preview: string;
}

export const SearchPanel: React.FC<SearchPanelProps> = ({ projectId, branchId, onOpenFile }) => {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    try {
      const res = await apiRequest<{ matches: SearchMatch[] }>(
        `/api/projects/${projectId}/branches/${branchId}/files/search?q=${encodeURIComponent(query.trim())}`
      );
      setMatches(res.matches);
      setSearched(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
        Search Across Project
      </div>
      <form onSubmit={handleSearch} className="p-2.5 border-b border-slate-200 dark:border-slate-800 space-y-2">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find symbol or text..."
            className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-md bg-slate-50 dark:bg-[#0B0F17] border border-slate-200 dark:border-slate-800"
          />
        </div>
        <button
          type="submit"
          disabled={loading}
          className="w-full py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium"
        >
          {loading ? 'Searching...' : 'Search Branch'}
        </button>
      </form>

      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {!searched ? (
          <p className="text-xs text-slate-500 p-2">
            Search all files in the active branch by keyword or identifier.
          </p>
        ) : matches.length === 0 ? (
          <p className="text-xs text-slate-500 p-2">No matches found for &ldquo;{query}&rdquo;.</p>
        ) : (
          matches.map((m, idx) => (
            <button
              key={`${m.fileId}-${m.line}-${idx}`}
              type="button"
              onClick={() => onOpenFile(m.fileId)}
              className="w-full text-left p-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800/60 border border-slate-200/70 dark:border-slate-800/80 space-y-1"
            >
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="truncate text-sky-600 dark:text-sky-400">{m.path}</span>
                <span className="text-slate-400 tabular-nums shrink-0">Ln {m.line}</span>
              </div>
              <div className="text-xs font-mono text-slate-600 dark:text-slate-300 truncate">{m.preview}</div>
            </button>
          ))
        )}
      </div>
    </div>
  );
};
