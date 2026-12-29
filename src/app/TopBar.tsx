// File name, undo, find, save.
import { CircleQuestionMark, Download, FolderOpen, Redo2, Save, Search, Undo2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { desktop } from './desktop.ts';
import { chooseFile, redo, save, set, undo, useApp } from './store.ts';
import { Tool } from './ui.tsx';

// On claude.ai this shows the share button; everywhere else it is nothing.
declare module 'react' { namespace JSX { interface IntrinsicElements { 'claude-share': { class?: string } } } }

export function TopBar() {
  const name = useApp((s) => s.name), doc = useApp((s) => s.doc), text = useApp((s) => s.text), finding = useApp((s) => s.finding), field = useRef<HTMLInputElement>(null);
  const shown = name.replace(/\.pdf$/i, ''), canUndo = !!(text ? text.canUndo || text.changed || doc?.undo : doc?.undo), canRedo = !!(text ? text.canRedo : doc?.redo);
  useEffect(() => { if (field.current && document.activeElement !== field.current) field.current.value = shown; }, [shown]);
  const what = (s: string | null | undefined): string => (s ? `: ${s.toLowerCase()}` : '');
  return (
    <header className="top">
      <Tool text icon={<FolderOpen size={20} />} label="Open PDF" className="open" onClick={() => void chooseFile()} />
      <label className="name">
        <span className="hide">File name</span>
        <input ref={field} id="file-name" defaultValue={shown} spellCheck={false} autoComplete="off" onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') e.currentTarget.value = shown; e.currentTarget.blur(); } }}
          onBlur={(e) => { const v = e.target.value.trim().replace(/[\\/:*?"<>|]+/g, ' ').trim(); if (v) set({ name: `${v}.pdf` }); else e.target.value = shown; }} />
        {doc?.changed || text?.changed ? <span className="unsaved" title="Not saved yet"><span className="hide">Not saved yet</span></span> : null}
      </label>
      <span className="group">
        <Tool icon={<Undo2 size={20} />} label={`Undo${text ? '' : what(doc?.undo)}`} disabled={!canUndo} onMouseDown={(e) => e.preventDefault()} onClick={() => void undo()} />
        <Tool icon={<Redo2 size={20} />} label={`Do it again${text ? '' : what(doc?.redo)}`} disabled={!canRedo} onMouseDown={(e) => e.preventDefault()} onClick={() => void redo()} />
      </span>
      <Tool text icon={<Search size={20} />} label="Find" className="find-btn" on={finding} disabled={!doc} onClick={() => set({ finding: !finding })} />
      <Tool icon={<CircleQuestionMark size={20} />} label="Help" onClick={() => set({ dialog: 'help' })} />
      <claude-share />
      <button type="button" className="btn wide save" disabled={!doc} onClick={() => void save()}>{desktop ? <Save size={20} /> : <Download size={20} />}<span>Save PDF</span></button>
    </header>
  );
}
