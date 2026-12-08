import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProgramOption } from '../types';

interface ProgramSelectorProps {
  programs: ProgramOption[];
  selectedProgramName: string;
  selectedProgramId?: number;
  isLoading: boolean;
  isSwitching: boolean;
  disabled: boolean;
  onSelect: (program: ProgramOption) => void;
  onRefresh: () => void;
}

export function ProgramSelector({
  programs,
  selectedProgramName,
  selectedProgramId,
  isLoading,
  isSwitching,
  disabled,
  onSelect,
  onRefresh,
}: ProgramSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return programs;
    return programs.filter(
      (p) =>
        p.name.toLowerCase().includes(q) || String(p.id).includes(q),
    );
  }, [programs, query]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [query, open]);

  useEffect(() => {
    if (!open) return;
    searchInputRef.current?.focus();

    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const handleChoose = (program: ProgramOption) => {
    setOpen(false);
    setQuery('');
    if (
      program.name === selectedProgramName &&
      (selectedProgramId === undefined || program.id === selectedProgramId)
    ) {
      return;
    }
    onSelect(program);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx((prev) =>
        filtered.length === 0 ? 0 : (prev + 1) % filtered.length,
      );
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx((prev) =>
        filtered.length === 0
          ? 0
          : (prev - 1 + filtered.length) % filtered.length,
      );
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = filtered[highlightIdx];
      if (target) {
        handleChoose(target);
      }
    }
  };

  return (
    <div className="program-selector" ref={containerRef}>
      <button
        type="button"
        className={`badge badge-program program-trigger ${open ? 'is-open' : ''}`}
        onClick={() => {
          if (disabled || isSwitching) return;
          setOpen((prev) => !prev);
        }}
        disabled={disabled || isSwitching}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`Switch SurveyMonkey Apply program (${selectedProgramName})`}
      >
        <span className="program-trigger-text">
          {isSwitching ? 'Switching program...' : selectedProgramName}
        </span>
        <span className="program-trigger-caret" aria-hidden="true">
          {open ? '▴' : '▾'}
        </span>
      </button>

      {open && (
        <div className="program-dropdown" role="dialog" aria-label="Select program">
          <div className="program-search-row">
            <input
              ref={searchInputRef}
              type="search"
              className="program-search-input"
              placeholder="Search programs by name or ID..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
              aria-label="Search SurveyMonkey Apply programs"
            />
            <button
              type="button"
              className="btn-program-refresh"
              onClick={onRefresh}
              disabled={isLoading}
              title="Refresh accessible programs from SurveyMonkey Apply"
            >
              {isLoading ? '…' : '↻'}
            </button>
          </div>

          <div className="program-dropdown-meta">
            {isLoading
              ? 'Loading accessible programs...'
              : `${filtered.length} of ${programs.length} program${programs.length === 1 ? '' : 's'}`}
          </div>

          <ul className="program-list" role="listbox">
            {filtered.length === 0 ? (
              <li className="program-empty">
                {isLoading ? 'Fetching programs...' : 'No matching programs'}
              </li>
            ) : (
              filtered.map((program, idx) => {
                const isSelected =
                  selectedProgramId !== undefined
                    ? program.id === selectedProgramId
                    : program.name.toLowerCase() ===
                      selectedProgramName.toLowerCase();
                const isHighlighted = idx === highlightIdx;
                return (
                  <li key={`${program.id}-${program.name}`} role="option" aria-selected={isSelected}>
                    <button
                      type="button"
                      className={`program-option ${isSelected ? 'is-selected' : ''} ${
                        isHighlighted ? 'is-highlighted' : ''
                      }`}
                      onMouseEnter={() => setHighlightIdx(idx)}
                      onClick={() => handleChoose(program)}
                    >
                      <span className="program-option-name">{program.name}</span>
                      <span className="program-option-id">#{program.id}</span>
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
