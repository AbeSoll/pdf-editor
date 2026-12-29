// The tools at the side.
import { Eraser, Highlighter, ImagePlus, MousePointer2, Pencil, Shapes, Signature, Type } from 'lucide-react';
import type { ReactNode } from 'react';
import { pickFiles } from './files.ts';
import { insertPicture, set, setTool, useApp, type Tool as ToolName } from './store.ts';

export function Rail() {
  const tool = useApp((s) => s.tool), off = useApp((s) => s.readOnly || !s.doc), dialog = useApp((s) => s.dialog);
  const item = (id: string, icon: ReactNode, label: string, on: boolean, act: () => void): ReactNode => (
    <button key={id} type="button" className={`tool${on ? ' on' : ''}`} aria-pressed={on} disabled={off} onClick={act}>{icon}<span>{label}</span></button>
  );
  const mode = (id: ToolName, icon: ReactNode, label: string): ReactNode => item(id, icon, label, tool === id && dialog !== 'sign', () => void setTool(id));
  return (
    <nav className="rail" aria-label="Tools">
      {mode('edit', <MousePointer2 size={22} />, 'Edit')}
      {mode('text', <Type size={22} />, 'Add text')}
      {item('picture', <ImagePlus size={22} />, 'Picture', false, () => void pickFiles('image/*').then(([f]) => { if (f) void insertPicture(f); }))}
      {item('sign', <Signature size={22} />, 'Sign', dialog === 'sign', () => set({ dialog: 'sign' }))}
      {mode('draw', <Pencil size={22} />, 'Draw')}
      {mode('highlight', <Highlighter size={22} />, 'Highlight')}
      {mode('shape', <Shapes size={22} />, 'Shapes')}
      {mode('erase', <Eraser size={22} />, 'Erase')}
    </nav>
  );
}
